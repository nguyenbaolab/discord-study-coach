// 09:00 day lock, progress checks, and the 21:00 evening check-in.
// Scheduled lines are templates. No model call.
import { listActivityDates } from "../db/activity";
import { getSetting, setSetting } from "../db/settings";
import { listOpenTasks, markTaskReminded, type Task } from "../db/tasks";
import { renderDayLock, renderProgressCheck, type CommittedTask } from "../logic/progress-messages";
import { sameStandingTitle } from "../logic/standing";
import { activeCommitment } from "./commitment";
import { clearMissedStanding, missedStandingQuestion } from "./standing";
import { renderReminderMessages } from "../logic/reminder-messages";
import { eveningReminders, morningReminders, type Reminder } from "../logic/reminders";
import type { DueJob } from "../logic/schedule";
import { standingTasksFor } from "../logic/standing";
import { computeStreak } from "../logic/streak";
import { localDateOf } from "../logic/time";
import { sendAndRecord } from "./outbox";
import { reminderTaskIds } from "./reminders";
import { errorText, type Runtime } from "./runtime";

const MESSAGE_LIMIT = 2000;

interface Outgoing {
  content: string;
  /** Tasks named in this message. */
  taskIds: number[];
}

async function streakLine({ env, now }: Runtime): Promise<string> {
  const dates = await listActivityDates(env.DB, env.COACHEE_USER_ID, {
    to: localDateOf(now, env.TIMEZONE),
  });
  const { current, activeToday } = computeStreak(dates, now, env.TIMEZONE);
  if (current === 0) return "Chuỗi: 0 ngày.";
  const today = activeToday ? " Hôm nay đã tính." : " Hôm nay chưa có.";
  return `Chuỗi: ${current} ngày.${today}`;
}

function standingOpen(tasks: readonly Task[], localDate: string): Task[] {
  const titles = standingTasksFor(localDate).map((spec) => spec.title);
  return titles.flatMap((title) => {
    const task = tasks.find(
      (item) => sameStandingTitle(item.title, title) && item.dueDate === localDate,
    );
    return task ? [task] : [];
  });
}

async function progressLine(runtime: Runtime, job: DueJob): Promise<string> {
  const commitment: CommittedTask | null = await activeCommitment(
    runtime.env.DB,
    runtime.now,
    runtime.env.TIMEZONE,
  );
  return renderProgressCheck(job.slot, job.localDate, commitment);
}

async function withMissed(runtime: Runtime, localDate: string, content: string): Promise<string> {
  const missed = await missedStandingQuestion(runtime.env.DB, localDate);
  if (!missed) return content;
  return `${content}\n\n${missed}`;
}

// Attach the first reminder block to the greeting when it still fits.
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

// Log only. The message already arrived, so a flag error must not rerun the job.
async function markSent({ env }: Runtime, reminders: Reminder[], taskIds: number[]): Promise<void> {
  for (const { task, kind } of reminders) {
    if (kind === "custom" || !taskIds.includes(task.id)) continue;
    try {
      await markTaskReminded(env.DB, task.id, kind);
    } catch (error) {
      console.error(`[check-in] không bật được cờ nhắc của việc #${task.id}:`, errorText(error));
    }
  }
}

async function sendProgress(runtime: Runtime, job: DueJob): Promise<void> {
  const { env, now } = runtime;
  const greetedKey = `checkin_greeted:${job.key}`;
  if ((await getSetting(env.DB, greetedKey)) !== null) return;
  const content = await withMissed(runtime, job.localDate, await progressLine(runtime, job));
  await sendAndRecord(runtime, env.CHANNEL_CHECKIN_ID, content);
  await clearMissedStanding(env.DB, job.localDate);
  await setSetting(env.DB, greetedKey, now.toISOString(), now);
}

/**
 * Send the day lock, a progress check, or the 21:00 evening check-in to #check-in.
 * Throws if a message is still unsent. A retry does not repeat a greeting that
 * already went out; reminder flags flip only for messages that were sent.
 */
export async function sendCheckin(runtime: Runtime, job: DueJob): Promise<void> {
  if (job.kind === "progress") {
    await sendProgress(runtime, job);
    return;
  }

  const { env, now } = runtime;
  const greetedKey = `checkin_greeted:${job.key}`;
  const greeted = (await getSetting(env.DB, greetedKey)) !== null;
  const morning = job.kind === "checkin-morning";

  const tasks = await listOpenTasks(env.DB);
  const locked = standingOpen(tasks, job.localDate);
  const lockedIds = new Set(locked.map((task) => task.id));
  const { reminders: planned } = (morning ? morningReminders : eveningReminders)(
    tasks,
    now,
    env.TIMEZONE,
  );
  const reminders = morning ? planned.filter((item) => !lockedIds.has(item.task.id)) : planned;

  let greeting: string | null = null;
  if (!greeted) {
    const line = morning
      ? renderDayLock(job.slot, locked)
      : `${await progressLine(runtime, job)}\n\n${await streakLine(runtime)}`;
    greeting = await withMissed(runtime, job.localDate, line);
  }

  const messages = compose(greeting, renderReminderMessages(reminders, now, env.TIMEZONE));
  for (const [index, message] of messages.entries()) {
    await sendAndRecord(runtime, env.CHANNEL_CHECKIN_ID, message.content);
    if (greeting !== null && index === 0) await clearMissedStanding(env.DB, job.localDate);
    await markSent(runtime, reminders, message.taskIds);
    if (greeting !== null && index === 0 && messages.length > 1) {
      await setSetting(env.DB, greetedKey, now.toISOString(), now);
    }
  }
}
