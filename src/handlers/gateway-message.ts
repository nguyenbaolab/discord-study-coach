// Tin nhắn thường đọc được qua Gateway: lưu lại, ghi check-in, trả lời bằng AI.
import { runChat } from "../ai/chat";
import { addCheckin, type CheckinKind } from "../db/checkins";
import { saveMessage } from "../db/messages";
import type { Env } from "../env";
import { RESET_FAILED } from "../logic/reset";
import { localDateOf, toLocalDateTime } from "../logic/time";
import { updateBoardSafely } from "../jobs/board";
import { loadContext } from "../jobs/context";
import { parseDiscordTime, sendAndRecord } from "../jobs/outbox";
import { suggestRanker } from "../jobs/ranking";
import { handleResetMessage, type ResetReply } from "../jobs/reset";
import { createRuntime, errorText, type AppDeps, type Runtime } from "../jobs/runtime";
import { acceptWeeklyAnswer, finalizeWeek } from "../jobs/weekly";

/** Phần cần dùng của payload `MESSAGE_CREATE` từ Discord Gateway (giữ nguyên tên trường gốc). */
export interface GatewayMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  author: {
    id: string;
    username: string;
    global_name?: string | null;
    bot?: boolean;
  };
  content: string;
  /** Loại tin của Discord: 0 = thường, 19 = trả lời; còn lại là tin hệ thống. */
  type?: number;
  /** ISO 8601 do Discord gửi, ví dụ "2026-12-01T10:00:00.000000+00:00". */
  timestamp: string;
}

const USER_MESSAGE_TYPES = new Set([0, 19]);

export const WEEKLY_ANSWER_ACK = "Đã ghi. Tôi giữ những gì bạn nêu cho tuần sau.";

/** Tin trong #check-in: 05:00–11:59 là sáng, từ 18:00 là tối, còn lại là tự do. */
export function checkinKind(at: Date, timeZone: string): CheckinKind {
  const { hour } = toLocalDateTime(at, timeZone);
  if (hour >= 5 && hour < 12) return "morning";
  return hour >= 18 ? "evening" : "free";
}

// Trong #tóm-tắt-tuần chỉ nhận câu trả lời của cô ấy cho câu hỏi đang chờ.
async function handleWeeklyChannel(
  runtime: Runtime,
  msg: GatewayMessage,
  text: string,
  sentAt: Date,
): Promise<void> {
  if (msg.author.id !== runtime.env.COACHEE_USER_ID) return;
  if (!(await acceptWeeklyAnswer(runtime, text, sentAt))) return;
  try {
    await sendAndRecord(runtime, msg.channel_id, WEEKLY_ANSWER_ACK);
  } catch (error) {
    console.error("[tin nhắn] không gửi được lời xác nhận:", errorText(error));
  }
  // Lỗi ở đây thì cron làm tiếp.
  await finalizeWeek(runtime);
}

/** Idempotent theo id tin nhắn: Gateway resume có thể gửi lại sự kiện cũ. */
export async function handleGatewayMessage(
  env: Env,
  msg: GatewayMessage,
  deps: AppDeps = {},
): Promise<void> {
  if (msg.author.bot) return;
  const runtime = createRuntime(env, deps);
  const sentAt = parseDiscordTime(msg.timestamp, runtime.now);
  const isNew = await saveMessage(env.DB, {
    id: msg.id,
    channelId: msg.channel_id,
    authorId: msg.author.id,
    isBot: false,
    content: msg.content,
    createdAt: sentAt,
  });
  if (!isNew) return;

  const text = msg.content.trim();
  // Tin chỉ có ảnh/sticker và tin hệ thống (vd. "đã ghim tin nhắn") không cần trả lời.
  if (text === "" || !USER_MESSAGE_TYPES.has(msg.type ?? 0)) return;

  if (msg.channel_id === env.CHANNEL_WEEKLY_ID) {
    return handleWeeklyChannel(runtime, msg, text, sentAt);
  }
  const chatChannels = [env.CHANNEL_CHAT_ID, env.CHANNEL_TASKS_ID, env.CHANNEL_CHECKIN_ID];
  if (!chatChannels.includes(msg.channel_id)) return;

  const isCoachee = msg.author.id === env.COACHEE_USER_ID;
  if (isCoachee && msg.channel_id === env.CHANNEL_CHECKIN_ID) {
    await addCheckin(
      env.DB,
      {
        localDate: localDateOf(sentAt, env.TIMEZONE),
        kind: checkinKind(sentAt, env.TIMEZONE),
        content: text,
        authorId: msg.author.id,
      },
      sentAt,
    );
  }

  // A reset is a command, not a chat: fixed reply, no model call.
  if (isCoachee) {
    let reset: ResetReply | null;
    try {
      reset = await handleResetMessage(
        { db: env.DB, now: runtime.now, timeZone: env.TIMEZONE },
        { channelId: msg.channel_id, text },
      );
    } catch (error) {
      console.error("[reset] lỗi:", errorText(error));
      // Reset is idempotent, so she can just send it again. Refresh the board in case
      // the tasks were already set aside.
      reset = { reply: RESET_FAILED, tasksChanged: true };
    }
    if (reset) {
      try {
        await sendAndRecord(runtime, msg.channel_id, reset.reply);
      } finally {
        if (reset.tasksChanged) await updateBoardSafely(runtime);
      }
      return;
    }
  }

  const { reply, tasksChanged } = await runChat({
    env,
    contextText: await loadContext(runtime, { excludeMessageId: msg.id }),
    userMessage: text,
    channel: msg.channel_id,
    speaker: isCoachee ? "coachee" : "owner",
    deps: { ...runtime.ai, rankNextTasks: suggestRanker, now: () => runtime.now },
  });
  try {
    await sendAndRecord(runtime, msg.channel_id, reply);
  } finally {
    // Việc đã đổi thì bảng phải đổi, kể cả khi gửi câu trả lời bị lỗi.
    if (tasksChanged) await updateBoardSafely(runtime);
  }
}
