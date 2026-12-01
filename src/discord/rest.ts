// Client Discord REST v10 tối thiểu bằng fetch.
import type { Env } from "../env";
import { truncate } from "./text";

const API_BASE = "https://discord.com/api/v10";
const USER_AGENT = "DiscordBot (discord-study-coach, 0.1.0)";

/** Phần của object message mà Worker cần; Discord trả thêm nhiều trường khác. */
export interface DiscordMessage {
  id: string;
  channel_id: string;
  content: string;
  timestamp: string;
  pinned: boolean;
  author: { id: string; username: string; bot?: boolean };
}

export interface AllowedMentions {
  parse?: ("users" | "roles" | "everyone")[];
  users?: string[];
  roles?: string[];
}

export interface MessageOptions {
  /** Mặc định không ping ai, kể cả khi nội dung có "@everyone". */
  allowedMentions?: AllowedMentions;
}

export class DiscordApiError extends Error {
  override name = "DiscordApiError";

  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
    /** Mã lỗi JSON của Discord, nếu có. */
    readonly code: number | null,
    /** Số giây Discord yêu cầu chờ (chỉ với 429). */
    readonly retryAfter: number | null,
    detail: string,
  ) {
    super(`Discord ${method} ${path} failed: ${status} ${detail}`.trim());
  }
}

export interface RestOptions {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  /** Số lần thử lại tối đa khi bị 429. */
  maxRetries?: number;
  /** Discord bảo chờ lâu hơn mức này thì ném lỗi ngay. */
  maxRetryAfterSeconds?: number;
}

export interface DiscordRest {
  sendMessage(channelId: string, content: string, options?: MessageOptions): Promise<DiscordMessage>;
  editMessage(
    channelId: string,
    messageId: string,
    content: string,
    options?: MessageOptions,
  ): Promise<DiscordMessage>;
  /** Cần quyền PIN_MESSAGES trong kênh. */
  pinMessage(channelId: string, messageId: string): Promise<void>;
  getMessage(channelId: string, messageId: string): Promise<DiscordMessage>;
}

interface ErrorBody {
  message?: string;
  code?: number;
  retry_after?: number;
}

export function createDiscordRest(
  env: Pick<Env, "DISCORD_BOT_TOKEN">,
  options: RestOptions = {},
): DiscordRest {
  // Gọi fetch toàn cục qua hàm bọc để Workers không báo "Illegal invocation".
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const sleep = options.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  const maxRetries = options.maxRetries ?? 2;
  const maxRetryAfter = options.maxRetryAfterSeconds ?? 5;

  async function request(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      "User-Agent": USER_AGENT,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    for (let attempt = 0; ; attempt++) {
      const response = await doFetch(`${API_BASE}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.ok) return response;

      const error = ((await response.json().catch(() => null)) ?? {}) as ErrorBody;
      let retryAfter: number | null = null;
      if (response.status === 429) {
        const header = Number(response.headers.get("Retry-After") ?? Number.NaN);
        retryAfter = error.retry_after ?? (Number.isFinite(header) ? header : 1);
        if (attempt < maxRetries && retryAfter <= maxRetryAfter) {
          await sleep(Math.ceil(retryAfter * 1000));
          continue;
        }
      }
      throw new DiscordApiError(
        response.status,
        method,
        path,
        error.code ?? null,
        retryAfter,
        error.message ?? "",
      );
    }
  }

  const messages = (channelId: string): string =>
    `/channels/${encodeURIComponent(channelId)}/messages`;

  const messageBody = (content: string, { allowedMentions }: MessageOptions) => ({
    content: truncate(content),
    allowed_mentions: allowedMentions ?? { parse: [] },
  });

  return {
    async sendMessage(channelId, content, messageOptions = {}) {
      const response = await request(
        "POST",
        messages(channelId),
        messageBody(content, messageOptions),
      );
      return response.json<DiscordMessage>();
    },
    async editMessage(channelId, messageId, content, messageOptions = {}) {
      const response = await request(
        "PATCH",
        `${messages(channelId)}/${encodeURIComponent(messageId)}`,
        messageBody(content, messageOptions),
      );
      return response.json<DiscordMessage>();
    },
    async pinMessage(channelId, messageId) {
      await request("PUT", `${messages(channelId)}/pins/${encodeURIComponent(messageId)}`);
    },
    async getMessage(channelId, messageId) {
      const response = await request(
        "GET",
        `${messages(channelId)}/${encodeURIComponent(messageId)}`,
      );
      return response.json<DiscordMessage>();
    },
  };
}
