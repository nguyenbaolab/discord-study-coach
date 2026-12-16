// One open row per standing task per local day. Older unfinished rows are expired.
import { foldVietnamese } from "../db/text";
import { claimJob, getJobRanAt, releaseJob } from "../db/job-runs";
import {
  createTask,
  expireTask,
  listOpenTasks,
  listTasksDueOn,
  updateTask,
  type Task,
} from "../db/tasks";
import { standingTasksFor, type StandingSpec } from "../logic/standing";
import type { Runtime } from "./runtime";

const STALE_CLAIM_MS = 2 * 60_000;

function sameTitle(title: string, specTitle: string): boolean {
  return foldVietnamese(title) === foldVietnamese(specTitle);
}

async function createStanding(
  runtime: Runtime,
  localDate: string,
  spec: StandingSpec,
): Promise<void> {
  const { env, now } = runtime;
  const key = `standing:${localDate}:${spec.slug}`;
  const already = async (): Promise<boolean> => {
    const open = await listOpenTasks(env.DB);
    return open.some((task) => sameTitle(task.title, spec.title) && task.dueDate === localDate);
  };
  const claim = (): Promise<boolean> => claimJob(env.DB, key, now);
  if (!(await claim())) {
    if (await already()) return;
    const ranAt = await getJobRanAt(env.DB, key);
    const age = ranAt === null ? STALE_CLAIM_MS : now.getTime() - Date.parse(ranAt);
    if (age < STALE_CLAIM_MS) return;
    await releaseJob(env.DB, key);
    if (!(await claim())) return;
  }
  try {
    if (!(await already())) {
      await createTask(env.DB, { title: spec.title, dueDate: localDate }, now);
    }
  } catch (error) {
    await releaseJob(env.DB, key);
    throw error;
  }
}

/** Expire earlier unfinished copies and make sure today has exactly one open row. */
export async function ensureStandingTasks(runtime: Runtime, localDate: string): Promise<void> {
  const { env } = runtime;
  const open = await listOpenTasks(env.DB);
  for (const spec of standingTasksFor(localDate)) {
    const matches = open.filter((task) => sameTitle(task.title, spec.title));
    for (const old of matches) {
      if (old.dueDate !== null && old.dueDate < localDate) await expireTask(env.DB, old.id);
    }
    const today = matches.filter((task) => task.dueDate === localDate);
    const undated = matches.filter((task) => task.dueDate === null);
    const alreadyToday = (await listTasksDueOn(env.DB, localDate)).some(
      (task) => task.status !== "expired" && sameTitle(task.title, spec.title),
    );
    if (today.length > 0 || alreadyToday) {
      await expireExtras(env.DB, today.slice(1));
      await expireExtras(env.DB, undated);
      continue;
    }
    const [adopt, ...rest] = undated;
    if (adopt) {
      await updateTask(env.DB, adopt.id, { dueDate: localDate });
      await expireExtras(env.DB, rest);
      continue;
    }
    await createStanding(runtime, localDate, spec);
  }
}

async function expireExtras(db: D1Database, tasks: readonly Task[]): Promise<void> {
  for (const task of tasks) await expireTask(db, task.id);
}

/** After deadlines move, keep a single open row of each standing title on that date. */
export async function dedupeStandingOn(db: D1Database, localDate: string): Promise<void> {
  const open = await listOpenTasks(db);
  for (const spec of standingTasksFor(localDate)) {
    const same = open.filter(
      (task) => sameTitle(task.title, spec.title) && task.dueDate === localDate,
    );
    await expireExtras(db, same.slice(1));
  }
}
