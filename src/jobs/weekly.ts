// Tóm tắt tuần và luồng trí nhớ:
//   Chủ nhật 21:30  gửi tóm tắt (Sonnet) vào #tóm-tắt-tuần, hỏi "tuần sau giữ lại gì?"
//   cô ấy trả lời   viết lại bản trạng thái theo câu trả lời (Haiku)
//   quá 20:00 thứ Hai  giữ việc chưa xong và ý chính (không gọi AI)
//   cả hai trường hợp  phần còn lại được chép vào kho lưu trữ, không xoá gì.

import { AnthropicError } from "../ai/client";
import { askWhatToKeep, rewriteState, weeklySummary } from "../ai/generators";
import { addToArchive } from "../db/archive";
import { listCheckins } from "../db/checkins";
import { claimJob, releaseJob } from "../db/job-runs";
import { getSetting, setSetting } from "../db/settings";
import { getStateDoc, saveStateDoc } from "../db/state-doc";
import { listExpiredTasksBetween, listOpenTasks, listTasksDoneBetween } from "../db/tasks";
import {
  createPendingQuestion,
  getLatestPendingQuestion,
  getOpenPendingQuestion,
  getWeeklySummary,
  listExpiredPendingQuestions,
  resolvePendingQuestion,
  saveWeeklySummary,
  type PendingQuestion,
} from "../db/weekly";
import {
  EMPTY_ARCHIVE_CURSOR,
  fallbackState,
  planWeeklyArchive,
  type ArchiveCursor,
} from "../logic/archive";
import { oneLine, truncate } from "../logic/format";
import type { DueJob } from "../logic/schedule";
import { addDays, localDateOf, zonedToUtc } from "../logic/time";
import { loadContext } from "./context";
import { sendAndRecord } from "./outbox";
import type { Runtime } from "./runtime";

export const WEEKLY_QUESTION_KIND = "weekly_keep";
/** Hạn trả lời: giờ này của ngày thứ Hai ngay sau bản tóm tắt, trước check-in tối. */
export const ANSWER_DEADLINE_HOUR = 20;

export const ARCHIVE_CURSOR_KEY = "archive_cursor";
const SUMMARY_SENT_KEY = "weekly_summary_sent";
const FINALIZED_KEY = "weekly_finalized";
/** Mốc đủ xa để lấy mọi dữ liệu ở lần lưu trữ đầu tiên. */
const EARLIEST_DATE = "2000-01-01";
const STALE_LOCK_MS = 60 * 60_000;
const MAX_DONE_LINES = 60;

export const SUMMARY_FAILED_NOTICE = "Chưa viết được tóm tắt tuần. Tôi thử lại sau.";

/** Ngữ cảnh thường, thêm việc đã xong trong tuần (ngữ cảnh thường chỉ có việc chưa xong). */
async function weeklyContext(runtime: Runtime, job: DueJob): Promise<string> {
  const done = await listTasksDoneBetween(runtime.env.DB, job.weekStart, job.localDate);
  const lines = done
    .slice(-MAX_DONE_LINES)
    .map((task) => `- #${task.id} ${truncate(oneLine(task.title), 160)} (xong ${task.doneDate})`);
  const title = `## Việc đã xong trong tuần ${job.weekStart} đến ${job.localDate} (${done.length})`;
  const body = lines.length > 0 ? lines.join("\n") : "(không có)";
  const missed = await listExpiredTasksBetween(runtime.env.DB, job.weekStart, job.localDate);
  const missedLines = missed.map(
    (task) => `- #${task.id} ${truncate(oneLine(task.title), 160)} (không xong ${task.dueDate})`,
  );
  const missedTitle = `## Việc trong tuần không làm (${missed.length})`;
  const missedBody = missedLines.length > 0 ? missedLines.join("\n") : "(không có)";
  return `${await loadContext(runtime)}\n\n${title}\n${body}\n\n${missedTitle}\n${missedBody}`;
}

// Chạy lại sau lỗi thì bỏ qua các bước đã xong: không gọi AI và không gửi tóm tắt lần hai.
async function summarizeAndAsk(runtime: Runtime, job: DueJob): Promise<void> {
  const { env, ai, now } = runtime;
  let summary = (await getWeeklySummary(env.DB, job.weekStart))?.content;
  if (summary === undefined) {
    const contextText = await weeklyContext(runtime, job);
    summary = await weeklySummary({ env, contextText, deps: ai });
    await saveWeeklySummary(env.DB, job.weekStart, summary, now);
  }
  if ((await getSetting(env.DB, SUMMARY_SENT_KEY)) !== job.weekStart) {
    await sendAndRecord(runtime, env.CHANNEL_WEEKLY_ID, summary);
    await setSetting(env.DB, SUMMARY_SENT_KEY, job.weekStart, now);
  }
  const question = await sendAndRecord(runtime, env.CHANNEL_WEEKLY_ID, askWhatToKeep());
  await createPendingQuestion(
    env.DB,
    {
      kind: WEEKLY_QUESTION_KIND,
      refKey: job.weekStart,
      channelId: env.CHANNEL_WEEKLY_ID,
      messageId: question.id,
      expiresAt: zonedToUtc(addDays(job.localDate, 1), ANSWER_DEADLINE_HOUR, 0, env.TIMEZONE),
    },
    now,
  );
}

async function notifyFailureOnce(runtime: Runtime, job: DueJob): Promise<void> {
  const { env, now } = runtime;
  const key = `weekly-summary-notice:${job.localDate}`;
  if (!(await claimJob(env.DB, key, now))) return;
  try {
    await sendAndRecord(runtime, env.CHANNEL_WEEKLY_ID, SUMMARY_FAILED_NOTICE);
  } catch (error) {
    await releaseJob(env.DB, key);
    throw error;
  }
}

/** Ném lỗi nếu chưa xong để người gọi trả quyền job, lượt cron sau thử lại. */
export async function runWeeklySummary(runtime: Runtime, job: DueJob): Promise<void> {
  try {
    await summarizeAndAsk(runtime, job);
  } catch (error) {
    if (error instanceof AnthropicError) await notifyFailureOnce(runtime, job);
    throw error;
  }
}

/**
 * Nhận câu trả lời cho câu hỏi đang chờ. False nếu không có câu hỏi, tin được gửi trước
 * câu hỏi hoặc đã quá hạn. Gọi `finalizeWeek` sau đó để viết lại bản trạng thái.
 */
export async function acceptWeeklyAnswer(
  { env, now }: Runtime,
  answer: string,
  sentAt: Date,
): Promise<boolean> {
  const question = await getOpenPendingQuestion(env.DB, WEEKLY_QUESTION_KIND);
  if (!question) return false;
  if (sentAt < new Date(question.askedAt) || now >= new Date(question.expiresAt)) return false;
  return resolvePendingQuestion(env.DB, question.id, { status: "answered", answer }, now);
}

export async function closeExpiredWeeklyQuestions({ env, now }: Runtime): Promise<void> {
  for (const question of await listExpiredPendingQuestions(env.DB, now)) {
    if (question.kind !== WEEKLY_QUESTION_KIND) continue;
    await resolvePendingQuestion(env.DB, question.id, { status: "expired" }, now);
  }
}

async function loadCursor(db: D1Database): Promise<ArchiveCursor> {
  const stored = await getSetting(db, ARCHIVE_CURSOR_KEY);
  if (stored === null) return EMPTY_ARCHIVE_CURSOR;
  return { ...EMPTY_ARCHIVE_CURSOR, ...(JSON.parse(stored) as Partial<ArchiveCursor>) };
}

async function rewriteAndArchive(runtime: Runtime, question: PendingQuestion): Promise<void> {
  const { env, ai, now } = runtime;
  const timeZone = env.TIMEZONE;
  const today = localDateOf(now, timeZone);
  const cursor = await loadCursor(env.DB);
  const checkinsFrom = cursor.checkinsThrough
    ? addDays(cursor.checkinsThrough, 1)
    : EARLIEST_DATE;
  // Lùi một ngày cho chắc; planWeeklyArchive lọc lại theo mốc giờ.
  const doneFrom = cursor.tasksDoneThrough
    ? addDays(localDateOf(new Date(cursor.tasksDoneThrough), timeZone), -1)
    : EARLIEST_DATE;

  const oldState = await getStateDoc(env.DB);
  const openTasks = await listOpenTasks(env.DB);
  const doneTasks = await listTasksDoneBetween(env.DB, doneFrom, today);
  const checkins = await listCheckins(env.DB, checkinsFrom, today);
  const summary = (await getWeeklySummary(env.DB, question.refKey))?.content ?? "";

  const answer = question.status === "answered" ? question.answer : null;
  const nextState = answer
    ? await rewriteState({ env, deps: ai }, oldState?.content ?? "", summary, answer)
    : fallbackState(oldState, openTasks);

  const plan = planWeeklyArchive({
    now,
    checkins,
    tasks: [...openTasks, ...doneTasks],
    oldState,
    cursor,
    timeZone,
  });
  for (const draft of plan.archive) await addToArchive(env.DB, draft, now);
  // Lưu mốc ngay sau khi chép xong, để lỗi ở bước sau không làm chép trùng.
  await setSetting(env.DB, ARCHIVE_CURSOR_KEY, JSON.stringify(plan.cursor), now);
  await saveStateDoc(env.DB, nextState, now);
}

/**
 * Viết lại bản trạng thái cho câu hỏi tuần mới nhất đã đóng, đúng một lần. Gọi lại được:
 * lỗi giữa chừng thì lượt cron sau làm tiếp. True nếu lần gọi này đã viết.
 */
export async function finalizeWeek(runtime: Runtime): Promise<boolean> {
  const { env, now } = runtime;
  const question = await getLatestPendingQuestion(env.DB, WEEKLY_QUESTION_KIND);
  if (!question || question.status === "open") return false;
  if ((await getSetting(env.DB, FINALIZED_KEY)) === question.refKey) return false;

  const lock = `weekly-finalize:${question.refKey}`;
  if (!(await claimJob(env.DB, lock, now))) {
    // Lượt trước bị tắt giữa chừng, không kịp trả quyền: sau một giờ thì giành lại.
    const closedAt = new Date(question.resolvedAt ?? question.expiresAt).getTime();
    if (now.getTime() - closedAt < STALE_LOCK_MS) return false;
    await releaseJob(env.DB, lock);
    if (!(await claimJob(env.DB, lock, now))) return false;
  }
  try {
    await rewriteAndArchive(runtime, question);
    await setSetting(env.DB, FINALIZED_KEY, question.refKey, now);
  } catch (error) {
    await releaseJob(env.DB, lock);
    throw error;
  }
  return true;
}
