// Giờ nhắc riêng từng việc. Mẫu câu có sẵn, không gọi AI.
import { claimJob, releaseJob } from "../db/job-runs";
import { listDueCustomReminders, markCustomReminderSent, type Task } from "../db/tasks";
import { renderReminderMessages } from "../logic/reminder-messages";
import { customReminders } from "../logic/reminders";
import { isLunchQuiet } from "../logic/schedule";
import { sendAndRecord } from "./outbox";
import { errorText, type Runtime } from "./runtime";

/**
 * Id các việc có trong một tin nhắc do `renderReminderMessages` dựng, để chỉ bật cờ cho
 * việc đã thật sự gửi đi.
 */
export function reminderTaskIds(message: string): number[] {
  return [...message.matchAll(/^• #(\d+) /gm)].map((match) => Number(match[1]));
}

const lockKey = (task: Task): string => `reminder:${task.id}:${task.remindAt}`;

/** Gửi mọi giờ nhắc riêng đã đến vào #check-in. Không có gì thì chỉ đọc D1. */
export async function sendCustomReminders(runtime: Runtime): Promise<void> {
  const { env, now } = runtime;
  // Leave remind_sent_at unset so the first cron at or after 14:00 sends these.
  if (isLunchQuiet(now, env.TIMEZONE)) return;
  const due = await listDueCustomReminders(env.DB, now);
  if (due.length === 0) return;

  // Việc đã giành quyền mà chưa gửi được.
  const pending = new Map<number, Task>();
  try {
    for (const task of due) {
      if (await claimJob(env.DB, lockKey(task), now)) pending.set(task.id, task);
    }
    const { reminders } = customReminders([...pending.values()], now);
    for (const message of renderReminderMessages(reminders, now, env.TIMEZONE)) {
      await sendAndRecord(runtime, env.CHANNEL_CHECKIN_ID, message);
      for (const id of reminderTaskIds(message)) {
        pending.delete(id);
        try {
          await markCustomReminderSent(env.DB, id, now);
        } catch (error) {
          // Quyền đã giữ nên không gửi trùng; chỉ log.
          console.error(`[nhắc] không đánh dấu được việc #${id}:`, errorText(error));
        }
      }
    }
  } catch (error) {
    for (const task of pending.values()) await releaseJob(env.DB, lockKey(task));
    throw error;
  }
}
