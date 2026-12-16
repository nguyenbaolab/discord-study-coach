// Văn bản cho check-in và tóm tắt tuần. Tin nhắc hạn dùng mẫu câu ở src/logic, không qua AI.

import type { Task } from "../db";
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
const MAX_SUGGESTIONS = 3;

export interface GeneratorContext {
  env: Pick<Env, "ANTHROPIC_API_KEY">;
  /** Dữ liệu đã chọn sẵn, do người gọi dựng. */
  contextText: string;
  deps?: ClientDeps;
}

export type Suggestion = Pick<Task, "title"> &
  Partial<Pick<Task, "dueDate" | "estimateMinutes" | "complexity">>;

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

function suggestionLine(suggestion: Suggestion, index: number): string {
  const details = [
    suggestion.dueDate ? `hạn ${suggestion.dueDate}` : null,
    suggestion.estimateMinutes ? `khoảng ${suggestion.estimateMinutes} phút` : null,
    suggestion.complexity ? `độ khó ${suggestion.complexity}/3` : null,
  ].filter((detail) => detail !== null);
  const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
  return `${index + 1}. ${suggestion.title}${suffix}`;
}

/** Check-in sáng: diễn đạt tối đa 3 gợi ý đúng theo thứ tự truyền vào. */
export async function morningCheckin(
  ctx: GeneratorContext,
  suggestions: readonly Suggestion[],
): Promise<string> {
  const lines = suggestions.slice(0, MAX_SUGGESTIONS).map(suggestionLine).join("\n");
  const task = lines
    ? `Gợi ý việc hôm nay, đã xếp thứ tự sẵn:\n${wrapContext(lines)}\nDiễn đạt lại các gợi ý này, giữ đúng thứ tự, không xếp lại, không thêm hay bớt việc.`
    : "Hôm nay không có gợi ý việc nào; đừng bịa việc.";
  return orFallback(
    generate(ctx, {
      model: MODEL_CHAT,
      limit: MESSAGE_LIMIT,
      instruction: `Viết tin chốt việc buổi sáng, ngắn và thẳng. ${task} Không gợi ý nghỉ, không khen suông.`,
    }),
    clampText(
      lines
        ? `Chốt việc hôm nay, theo thứ tự này:\n${lines}\nLàm lần lượt. Xong việc nào thì báo.`
        : "Chốt việc hôm nay: chưa có việc nào trong danh sách. Thêm việc thì nói tên và giờ xong.",
      MESSAGE_LIMIT,
    ),
  );
}

/** Check-in tối: hỏi thăm tiến độ. */
export async function eveningCheckin(ctx: GeneratorContext): Promise<string> {
  return orFallback(
    generate(ctx, {
      model: MODEL_CHAT,
      limit: MESSAGE_LIMIT,
      instruction:
        "Viết câu hỏi tiến độ thật ngắn: làm được gì, tới đâu rồi. Chỉ ghi nhận việc đã xong thật. Không gợi ý nghỉ, không khen suông. Đừng nhắc hạn hay việc quá hạn (tin nhắc được gửi riêng).",
    }),
    "Làm được gì, tới đâu rồi? Nêu việc đã xong và phần còn lại.",
  );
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
