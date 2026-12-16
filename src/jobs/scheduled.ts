// Một lượt cron (5 phút). Không có gì đến giờ thì chỉ gọi gateway và đọc D1.
import { claimJob, releaseJob } from "../db/job-runs";
import type { Env } from "../env";
import { dueJobs, isLunchQuiet, type DueJob } from "../logic/schedule";
import { refreshBoardIfStale, updateBoardSafely } from "./board";
import { sendCheckin } from "./checkin";
import { getActivePause, postponeHeldReminders } from "./pause";
import { sendCustomReminders } from "./reminders";
import { createRuntime, errorText, type AppDeps, type Runtime } from "./runtime";
import { ensureStandingTasks } from "./standing";
import { closeExpiredWeeklyQuestions, finalizeWeek, runWeeklySummary } from "./weekly";

/** Mỗi phần chạy riêng: một phần lỗi không chặn các phần còn lại. */
async function step(name: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    console.error(`[cron] ${name} lỗi:`, errorText(error));
  }
}

/** Bảo đảm Durable Object đang giữ kết nối Gateway. */
async function ensureGateway(env: Env): Promise<void> {
  const response = await env.GATEWAY.getByName("gateway").fetch("https://gateway/ensure");
  await response.body?.cancel();
  if (!response.ok) throw new Error(`/ensure trả ${response.status}`);
}

// Giành quyền TRƯỚC khi gửi; gửi lỗi thì trả quyền để lượt sau (trong cửa sổ) thử lại.
async function runDueJob(runtime: Runtime, job: DueJob): Promise<void> {
  const { DB } = runtime.env;
  if (!(await claimJob(DB, job.key, runtime.now))) return;
  const weekly = job.kind === "weekly-summary";
  try {
    const pause = await getActivePause({
      db: DB,
      now: runtime.now,
      timeZone: runtime.env.TIMEZONE,
    });
    // Claim stays so the slot does not fire when the pause lifts inside the window.
    if (pause) return;
    if (!weekly) await ensureStandingTasks(runtime, job.localDate);
    await (weekly ? runWeeklySummary(runtime, job) : sendCheckin(runtime, job));
  } catch (error) {
    await releaseJob(DB, job.key);
    throw error;
  }
  // A board edit is still an automatic send. Hold it through lunch; 14:00 refreshes it.
  if (!weekly && !isLunchQuiet(runtime.now, runtime.env.TIMEZONE)) {
    await updateBoardSafely(runtime);
  }
}

export async function runScheduled(env: Env, deps: AppDeps = {}): Promise<void> {
  const runtime = createRuntime(env, deps);
  const gateway = step("gateway", () => ensureGateway(env));

  const clock = { db: env.DB, now: runtime.now, timeZone: env.TIMEZONE };
  const pause = await getActivePause(clock);
  // Also catches reminders set after the pause began.
  if (pause) {
    await step("dời giờ nhắc", () => postponeHeldReminders(clock, pause.until));
  }
  const held = isLunchQuiet(runtime.now, env.TIMEZONE) || pause !== null;
  if (!held) {
    await step("nhắc giờ riêng", () => sendCustomReminders(runtime));
  }
  for (const job of dueJobs(runtime.now, {}, env.TIMEZONE)) {
    await step(job.key, () => runDueJob(runtime, job));
  }
  await step("đóng câu hỏi tuần quá hạn", () => closeExpiredWeeklyQuestions(runtime));
  await step("viết bản trạng thái tuần", () => finalizeWeek(runtime));
  if (!held) {
    await step("bảng việc", () => refreshBoardIfStale(runtime));
  }

  await gateway;
}
