import type { Env } from "../env";
import { toLocalDate } from "../time";
import {
  clampText,
  createMessage,
  MODEL_CHAT,
  responseText,
  type ClientDeps,
  type MessageParam,
  type ToolResultBlock,
  type ToolUseBlock,
} from "./client";
import { addDays, formatLocalDateTime } from "./local-time";
import { CHAT_TOOL_RULES, systemBlocks, wrapContext } from "./persona";
import { executeTool, toolDefinitions, type RankNextTasks, type ToolContext } from "./tools";

/** Số lần gọi API tối đa cho một tin nhắn; lần cuối bắt model trả lời bằng chữ. */
export const MAX_CHAT_TURNS = 5;
export const DISCORD_LIMIT = 2000;
const CHAT_MAX_TOKENS = 2048;

export const CHAT_ERROR_REPLY =
  "Mình đang hơi trục trặc nên chưa trả lời được. Bạn nhắn lại sau một chút nhé 💛";
export const CHAT_ERROR_AFTER_CHANGE_REPLY =
  "Mình đã lưu thay đổi vào bảng việc rồi, nhưng đang hơi trục trặc nên chưa trả lời trọn vẹn được 💛";
export const CHAT_UNFINISHED_REPLY =
  "Mình chưa làm trọn được yêu cầu này. Bạn nói lại ngắn hơn một chút giúp mình nhé.";

export type ChatEnv = Pick<
  Env,
  | "DB"
  | "ANTHROPIC_API_KEY"
  | "TIMEZONE"
  | "CHANNEL_TASKS_ID"
  | "CHANNEL_CHECKIN_ID"
  | "CHANNEL_CHAT_ID"
  | "CHANNEL_WEEKLY_ID"
>;

export interface ChatDeps extends ClientDeps {
  /** Thiếu thì không đưa tool suggest_next cho model. */
  rankNextTasks?: RankNextTasks;
  now?: () => Date;
}

export interface ChatInput {
  env: ChatEnv;
  /** Ngữ cảnh do người gọi dựng (việc, check-in, bản trạng thái, tin gần đây). */
  contextText: string;
  userMessage: string;
  /** Id kênh Discord hoặc tên kênh. */
  channel: string;
  /** Người gửi tin này; mặc định là cô ấy. */
  speaker?: "coachee" | "owner";
  deps?: ChatDeps;
}

export interface ChatResult {
  reply: string;
  /** True nếu có việc được thêm hoặc sửa, để người gọi cập nhật bảng việc. */
  tasksChanged: boolean;
}

function channelName(env: ChatEnv, channel: string): string {
  const names: Record<string, string> = {
    [env.CHANNEL_TASKS_ID]: "#việc",
    [env.CHANNEL_CHECKIN_ID]: "#check-in",
    [env.CHANNEL_CHAT_ID]: "#trò-chuyện",
    [env.CHANNEL_WEEKLY_ID]: "#tóm-tắt-tuần",
  };
  return names[channel] ?? channel;
}

/** Giờ hiện tại và lịch 7 ngày tới, để model đổi "thứ Sáu" thành ngày. */
function calendarText(now: Date, timeZone: string): string {
  const today = toLocalDate(now, timeZone);
  const weekday = new Intl.DateTimeFormat("vi-VN", { weekday: "long", timeZone: "UTC" });
  const days = Array.from({ length: 8 }, (_, offset) => {
    const date = addDays(today, offset);
    return `${weekday.format(new Date(`${date}T12:00:00Z`))} ${date}`;
  });
  return `Bây giờ: ${formatLocalDateTime(now, timeZone)} (${timeZone}).
Hôm nay: ${days[0]}. Các ngày tới: ${days.slice(1).join("; ")}.`;
}

/** Trả lời một tin nhắn, có thể dùng tool. Không ném lỗi khi API hỏng. */
export async function runChat(input: ChatInput): Promise<ChatResult> {
  const { env, deps = {} } = input;
  const now = deps.now?.() ?? new Date();
  const toolContext: ToolContext = {
    db: env.DB,
    timeZone: env.TIMEZONE,
    now,
    rankNextTasks: deps.rankNextTasks,
  };
  const tools = toolDefinitions({ canSuggest: deps.rankNextTasks !== undefined });
  const system = systemBlocks(CHAT_TOOL_RULES);
  const speaker = input.speaker === "owner" ? "người dùng (không phải cô ấy)" : "cô ấy";
  const messages: MessageParam[] = [
    {
      role: "user",
      content: [
        { type: "text", text: wrapContext(`${calendarText(now, env.TIMEZONE)}\n\n${input.contextText}`) },
        {
          type: "text",
          text: `Tin nhắn mới ở kênh ${channelName(env, input.channel)}, người gửi: ${speaker}.`,
        },
        { type: "text", text: input.userMessage.trim() || "(tin nhắn trống)" },
      ],
    },
  ];

  let tasksChanged = false;
  const finish = (reply: string): ChatResult => ({
    reply: clampText(reply, DISCORD_LIMIT),
    tasksChanged,
  });
  const failure = (reply: string): ChatResult =>
    finish(tasksChanged ? CHAT_ERROR_AFTER_CHANGE_REPLY : reply);

  try {
    for (let turn = 1; turn <= MAX_CHAT_TURNS; turn++) {
      const last = turn === MAX_CHAT_TURNS;
      const response = await createMessage(
        env.ANTHROPIC_API_KEY,
        {
          model: MODEL_CHAT,
          max_tokens: CHAT_MAX_TOKENS,
          output_config: { effort: "low" },
          system,
          tools,
          tool_choice: { type: last ? "none" : "auto" },
          messages,
        },
        deps,
      );

      if (response.stop_reason !== "tool_use") {
        const text = responseText(response);
        // Từ chối hoặc không có chữ nào thì dùng câu dự phòng.
        if (response.stop_reason === "refusal" || text === "") {
          return failure(CHAT_UNFINISHED_REPLY);
        }
        return finish(text);
      }
      if (last) break;

      const results: ToolResultBlock[] = [];
      // Chạy lần lượt: tool sau có thể phụ thuộc tool trước (thêm rồi xem).
      for (const block of response.content) {
        if (block.type !== "tool_use") continue;
        const call = block as ToolUseBlock;
        const outcome = await executeTool(call.name, call.input, toolContext);
        tasksChanged ||= outcome.tasksChanged;
        results.push({
          type: "tool_result",
          tool_use_id: call.id,
          content: outcome.content,
          ...(outcome.isError ? { is_error: true } : {}),
        });
      }
      if (results.length === 0) return failure(CHAT_UNFINISHED_REPLY);
      // Giữ nguyên content (gồm cả thinking) và gửi mọi kết quả trong một tin.
      messages.push(
        { role: "assistant", content: response.content },
        { role: "user", content: results },
      );
    }
    return failure(CHAT_UNFINISHED_REPLY);
  } catch (error) {
    console.error("runChat failed:", error instanceof Error ? error.message : "unknown error");
    return failure(CHAT_ERROR_REPLY);
  }
}
