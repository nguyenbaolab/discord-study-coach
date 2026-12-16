// Văn bản cho check-in và tóm tắt tuần. Tin nhắc hạn dùng mẫu câu ở src/logic, không qua AI.

import type { Env } from "../env";
import {
  AnthropicError,
  clampText,
  createMessage,
  MODEL_CHAT,
  MODEL_WEEKLY,
  responseText,
  type ClientDeps,
} from "./client";
import { systemBlocks, wrapContext } from "./persona";

export const MESSAGE_LIMIT = 2000;
export const STATE_DOC_LIMIT = 1500;

export interface GeneratorContext {
  env: Pick<Env, "ANTHROPIC_API_KEY">;
  /** Dữ liệu đã chọn sẵn, do người gọi dựng. */
  contextText: string;
  deps?: ClientDeps;
}

async function generate(
  ctx: GeneratorContext,
  options: { model: typeof MODEL_CHAT | typeof MODEL_WEEKLY; instruction: string; limit: number },
): Promise<string> {
  const weekly = options.model === MODEL_WEEKLY;
  const response = await createMessage(
    ctx.env.ANTHROPIC_API_KEY,
    {
      model: options.model,
      // Phần suy nghĩ của model cũng tính vào max_tokens.
      max_tokens: weekly ? 6000 : 2048,
      output_config: { effort: weekly ? "medium" : "low" },
      system: systemBlocks(),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: wrapContext(ctx.contextText) },
            {
              type: "text",
              text: `${options.instruction}\nChỉ trả về đúng nội dung cần dùng, không mở đầu hay giải thích. Tối đa ${options.limit} ký tự.`,
            },
          ],
        },
      ],
    },
    weekly ? { timeoutMs: 90_000, ...ctx.deps } : ctx.deps,
  );
  const text = responseText(response);
  // Bị cắt giữa chừng hoặc bị từ chối thì coi như không dùng được.
  if (text === "" || response.stop_reason !== "end_turn") {
    throw new AnthropicError("invalid_response");
  }
  return clampText(text, options.limit);
}

async function orFallback(result: Promise<string>, fallback: string): Promise<string> {
  try {
    return await result;
  } catch (error) {
    if (!(error instanceof AnthropicError)) throw error;
    console.error("AI generator used fallback:", error.message);
    return fallback;
  }
}

/**
 * Tóm tắt Chủ nhật (Sonnet). Ném AnthropicError nếu API lỗi, để người gọi thử lại
 * thay vì lưu một bản tóm tắt giả.
 */
export async function weeklySummary(ctx: GeneratorContext): Promise<string> {
  return generate(ctx, {
    model: MODEL_WEEKLY,
    limit: MESSAGE_LIMIT,
    instruction:
      "Viết tóm tắt tuần dựa đúng trên dữ liệu: việc đã xong (chỉ ghi nhận việc xong thật), việc còn mở (nêu việc, không mỉa). Không khen suông, không khuyên nghỉ, không nói không sao. Ngắn.",
  });
}

/** Câu hỏi sau tóm tắt tuần. Mẫu cố định, không gọi AI. */
export function askWhatToKeep(): string {
  return "Tuần sau giữ lại gì? Nêu việc đang làm, thói quen, hoặc mục tiêu. Trả lời trước 20:00 thứ Hai. Không trả lời thì tôi giữ việc chưa xong và các ý chính.";
}

/**
 * Viết lại bản "trạng thái hiện tại" (tối đa ~1500 ký tự). `answer` null nghĩa là
 * không ai trả lời. API lỗi thì giữ bản cũ (kèm câu trả lời) để không mất gì.
 */
export async function rewriteState(
  ctx: Omit<GeneratorContext, "contextText">,
  oldState: string,
  weekSummary: string,
  answer: string | null,
): Promise<string> {
  const reply = answer?.trim() || null;
  const data = [
    `Bản trạng thái cũ:\n${oldState || "(chưa có)"}`,
    `Tóm tắt tuần:\n${weekSummary}`,
    reply ? `Câu trả lời "tuần sau giữ lại gì?":\n${reply}` : "Không có câu trả lời.",
  ].join("\n\n");
  const keep = reply
    ? "Ưu tiên giữ những gì câu trả lời yêu cầu."
    : "Không ai trả lời: tự giữ việc chưa xong và các ý chính.";
  // Câu trả lời đứng trước để không bị cắt mất khi bản cũ dài.
  const fallback = [reply ? `Muốn giữ: ${reply}` : "", oldState.trim()].filter(Boolean).join("\n\n");
  return orFallback(
    generate(
      { ...ctx, contextText: data },
      {
        model: MODEL_CHAT,
        limit: STATE_DOC_LIMIT,
        instruction: `Viết bản "trạng thái hiện tại" mới, ngắn gọn, gồm: đang tập trung gì, thói quen, mục tiêu. ${keep} Đây là ghi chú để bot nhớ, viết dạng gạch đầu dòng.`,
      },
    ),
    clampText(fallback || clampText(weekSummary, STATE_DOC_LIMIT), STATE_DOC_LIMIT),
  );
}
