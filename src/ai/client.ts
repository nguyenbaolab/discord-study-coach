// Gọi Anthropic Messages API bằng fetch (không dùng SDK).
// Không bao giờ log hay đưa key, header, nội dung request vào thông báo lỗi.

/** Chat, check-in, nhắc, viết lại bản trạng thái. */
export const MODEL_CHAT = "claude-haiku-5-5";
/** Chỉ dùng cho tóm tắt Chủ nhật. */
export const MODEL_WEEKLY = "claude-sonnet-5-5";

export const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2026-10-21";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2;
const BASE_DELAY_MS = 500;
/** retry-after dài hơn mức này thì bỏ cuộc, không giữ Worker chờ. */
const MAX_DELAY_MS = 10_000;

export interface TextBlock {
  type: "text";
  text: string;
  cache_control?: { type: "ephemeral" };
}

export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

/** Gồm cả "thinking": phải gửi lại nguyên vẹn trong vòng tool use. */
export interface ThinkingBlock {
  type: "thinking" | "redacted_thinking";
  thinking?: string;
  signature?: string;
  data?: string;
}

export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock | ThinkingBlock;

export interface MessageParam {
  role: "user" | "assistant";
  content: string | ContentBlock[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export interface MessageRequest {
  model: typeof MODEL_CHAT | typeof MODEL_WEEKLY;
  max_tokens: number;
  system?: TextBlock[];
  messages: MessageParam[];
  tools?: ToolDefinition[];
  tool_choice?: { type: "auto" | "none" };
  output_config?: { effort: "low" | "medium" | "high" };
}

export interface MessageResponse {
  content: ContentBlock[];
  stop_reason: string | null;
}

export interface ClientDeps {
  /** Thay fetch thật trong test. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  /** Thời gian chờ tối đa cho MỖI lần thử. */
  timeoutMs?: number;
  /** Số lần thử lại sau lần đầu, chỉ cho 429 và 5xx (gồm 529). */
  maxRetries?: number;
}

export type AnthropicErrorKind = "http" | "timeout" | "network" | "invalid_response";

export class AnthropicError extends Error {
  constructor(
    readonly kind: AnthropicErrorKind,
    readonly status: number | null = null,
  ) {
    super(`Anthropic API error: ${kind}${status === null ? "" : ` ${status}`}`);
    this.name = "AnthropicError";
  }
}

function isRetryable(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Thời gian chờ trước lần thử lại; null nghĩa là server bảo chờ quá lâu. */
function retryDelay(retryAfter: string | null, attempt: number): number | null {
  const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000 <= MAX_DELAY_MS ? seconds * 1000 : null;
  }
  return Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
}

async function attemptOnce(
  apiKey: string,
  body: string,
  deps: ClientDeps,
): Promise<{ response: MessageResponse } | { status: number; retryAfter: string | null }> {
  const controller = new AbortController();
  // Hẹn giờ bao cả lúc đọc body.
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const init: RequestInit = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body,
      signal: controller.signal,
    };
    // Gọi fetch toàn cục trực tiếp: gán vào object rồi gọi sẽ lỗi "Illegal invocation".
    const res = deps.fetch
      ? await deps.fetch(ANTHROPIC_URL, init)
      : await fetch(ANTHROPIC_URL, init);
    if (!res.ok) {
      await res.body?.cancel();
      return { status: res.status, retryAfter: res.headers.get("retry-after") };
    }
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new AnthropicError("invalid_response", res.status);
    }
    const data = json as Partial<MessageResponse> | null;
    if (!data || !Array.isArray(data.content)) {
      throw new AnthropicError("invalid_response", res.status);
    }
    return { response: { content: data.content, stop_reason: data.stop_reason ?? null } };
  } catch (error) {
    if (error instanceof AnthropicError) throw error;
    // Không giữ lỗi gốc để tránh lộ thông tin request.
    throw new AnthropicError(controller.signal.aborted ? "timeout" : "network");
  } finally {
    clearTimeout(timer);
  }
}

/** Gửi một request; ném AnthropicError nếu không lấy được câu trả lời. */
export async function createMessage(
  apiKey: string,
  request: MessageRequest,
  deps: ClientDeps = {},
): Promise<MessageResponse> {
  const body = JSON.stringify(request);
  const maxRetries = deps.maxRetries ?? DEFAULT_MAX_RETRIES;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 0; ; attempt++) {
    const result = await attemptOnce(apiKey, body, deps);
    if ("response" in result) return result.response;
    const delay =
      attempt < maxRetries && isRetryable(result.status)
        ? retryDelay(result.retryAfter, attempt)
        : null;
    if (delay === null) throw new AnthropicError("http", result.status);
    await sleep(delay);
  }
}

/** Ghép các khối text của câu trả lời (bỏ qua thinking, tool_use). */
export function responseText(response: MessageResponse): string {
  return response.content
    .filter((block): block is TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim();
}

/** Cắt về tối đa `max` ký tự (đơn vị UTF-16), ưu tiên cắt ở ranh giới dòng hoặc từ. */
export function clampText(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max - 1);
  const boundary = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(" "));
  if (boundary > max / 2) cut = cut.slice(0, boundary);
  // Không để lại nửa cặp surrogate (emoji).
  return `${cut.replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;
}
