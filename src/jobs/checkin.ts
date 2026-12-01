// Check-in sáng và tối: lời chào của AI, sau đó là phần nhắc hạn bằng mẫu câu có sẵn.
import { clampText } from "../ai/client";
import { MESSAGE_LIMIT, eveningCheckin, morningCheckin } from "../ai/generators";
import { listActivityDates } from "../db/activity";
import { getSetting, setSetting } from "../db/settings";
import { listOpenTasks, markTaskReminded, type Task } from "../db/tasks";
import { topSuggestions } from "../logic/next";
import { renderReminderMessages } from "../logic/reminder-messages";
import { eveningReminders, morningReminders, type Reminder } from "../logic/reminders";
import type { DueJob } from "../logic/schedule";
import { computeStreak } from "../logic/streak";
import { localDateOf } from "../logic/time";
import { loadContext } from "./context";
import { sendAndRecord } from "./outbox";
import { reminderTaskIds } from "./reminders";
import { errorText, type Runtime } from "./runtime";

const SUGGESTION_COUNT = 3;

interface Outgoing {
  content: string;
  /** Việc được nhắc trong tin này. */
  taskIds: number[];
}

/** 2–3 gợi ý theo đúng thứ tự của hàm xếp hạng; AI chỉ diễn đạt. */
async function morningGreeting(runtime: Runtime, tasks: Task[]): Promise<string> {
  const { env, ai, now } = runtime;
  const suggestions = topSuggestions(tasks, now, SUGGESTION_COUNT, {
    timeZone: env.TIMEZONE,
  }).map((item) => item.task);
  return morningCheckin({ env, contextText: await loadContext(runtime), deps: ai }, suggestions);
}

async function streakLine({ env, now }: Runtime): Promise<string> {
  const dates = await listActivityDates(env.DB, env.COACHEE_USER_ID, {
    to: localDateOf(now, env.TIMEZONE),
  });
  const { current, activeToday } = computeStreak(dates, now, env.TIMEZONE);
  if (current === 0) return "🌱 Một câu trả lời tối nay là đủ để bắt đầu chuỗi mới.";
  const today = activeToday ? "" : " Nhắn một câu tối nay là hôm nay cũng được tính.";
  return `🔥 Chuỗi: ${current} ngày.${today}`;
}

async function eveningGreeting(runtime: Runtime): Promise<string> {
  const { env, ai } = runtime;
  const text = await eveningCheckin({ env, contextText: await loadContext(runtime), deps: ai });
  const streak = await streakLine(runtime);
  return `${clampText(text, MESSAGE_LIMIT - streak.length - 2)}\n\n${streak}`;
}

// Ghép phần nhắc đầu tiên vào ngay sau lời chào nếu còn chỗ.
function compose(greeting: string | null, reminderMessages: string[]): Outgoing[] {
  const messages = reminderMessages.map((content) => ({
    content,
    taskIds: reminderTaskIds(content),
  }));
  if (greeting === null) return messages;
  const [first, ...rest] = messages;
  if (first && greeting.length + first.content.length + 2 <= MESSAGE_LIMIT) {
    return [{ content: `${greeting}\n\n${first.content}`, taskIds: first.taskIds }, ...rest];
  }
  return [{ content: greeting, taskIds: [] }, ...messages];
}

// Chạy sau khi tin đã tới nơi nên lỗi chỉ được log, không làm job chạy lại.
async function markSent({ env }: Runtime, reminders: Reminder[], taskIds: number[]): Promise<void> {
  for (const { task, kind } of reminders) {
    // Nhắc giờ riêng không đi cùng check-in.
    if (kind === "custom" || !taskIds.includes(task.id)) continue;
    try {
      await markTaskReminded(env.DB, task.id, kind);
    } catch (error) {
      console.error(`[check-in] không bật được cờ nhắc của việc #${task.id}:`, errorText(error));
    }
  }
}

/**
 * Gửi check-in vào #check-in. Ném lỗi nếu còn tin chưa gửi được; chạy lại thì không
 * chào lần hai, chỉ gửi phần nhắc còn thiếu (cờ đã nhắc chỉ bật cho tin đã gửi).
 */
export async function sendCheckin(runtime: Runtime, job: DueJob): Promise<void> {
  const { env, now } = runtime;
  const greetedKey = `checkin_greeted:${job.key}`;
  const greeted = (await getSetting(env.DB, greetedKey)) !== null;
  const morning = job.kind === "checkin-morning";

  const tasks = await listOpenTasks(env.DB);
  const { reminders } = (morning ? morningReminders : eveningReminders)(tasks, now, env.TIMEZONE);
  let greeting: string | null = null;
  if (!greeted) {
    greeting = morning ? await morningGreeting(runtime, tasks) : await eveningGreeting(runtime);
  }

  const messages = compose(greeting, renderReminderMessages(reminders, now, env.TIMEZONE));
  for (const [index, message] of messages.entries()) {
    await sendAndRecord(runtime, env.CHANNEL_CHECKIN_ID, message.content);
    await markSent(runtime, reminders, message.taskIds);
    if (greeting !== null && index === 0 && messages.length > 1) {
      await setSetting(env.DB, greetedKey, now.toISOString(), now);
    }
  }
}
