// One open row per standing task per local day. Older unfinished rows are closed.
import { claimJob, getJobRanAt, releaseJob } from "../db/job-runs";
import { deleteSetting, getSetting, setSetting } from "../db/settings";
import {
  createTask,
  expireTask,
  listOpenTasks,
  listTasksDueOn,
  updateTask,
  type Task,
} from "../db/tasks";
import { sameStandingTitle, standingTasksFor, type StandingSpec } from "../logic/standing";
import { addDays } from "../logic/time";
import type { Runtime } from "./runtime";

const STALE_CLAIM_MS = 2 * 60_000;

function claimKey(localDate: string, slug: string): string {
  return `standing:${localDate}:${slug}`;
}

/** Set once the day's row exists. Separate from the claim, so moving that row does not look like a crash. */
function madeKey(localDate: string, slug: string): string {
  return `standing-made:${localDate}:${slug}`;
}

function missedKey(localDate: string): string {
  return `standing_missed:${localDate}`;
}

async function wasMade(db: D1Database, localDate: string, slug: string): Promise<boolean> {
  return (await getJobRanAt(db, madeKey(localDate, slug))) !== null;
}

async function markMade(db: D1Database, localDate: string, slug: string, now: Date): Promise<void> {
  await claimJob(db, madeKey(localDate, slug), now);
}

/** Pending reminder moves onto the row we keep. A reminder with nowhere to go stays on its own row. */
async function expireExtras(
  db: D1Database,
  keeper: Task | null,
  extras: readonly Task[],
): Promise<void> {
  let survivor = keeper !== null && keeper.status === "open" ? keeper : null;
  for (const extra of extras) {
    const pending = extra.remindAt !== null && extra.remindSentAt === null;
    if (pending && survivor === null) continue;
    if (pending && survivor !== null) {
      const keeperPending = survivor.remindAt !== null && survivor.remindSentAt === null;
      if (!keeperPending || extra.remindAt! < survivor.remindAt!) {
        survivor = (await updateTask(db, survivor.id, { remindAt: extra.remindAt })) ?? survivor;
      }
    }
    await expireTask(db, extra.id);
  }
}

async function createStanding(
  runtime: Runtime,
  localDate: string,
  spec: StandingSpec,
): Promise<void> {
  const { env, now } = runtime;
  if (await wasMade(env.DB, localDate, spec.slug)) return;
  const key = claimKey(localDate, spec.slug);
  const claim = (): Promise<boolean> => claimJob(env.DB, key, now);
  if (!(await claim())) {
    if (await wasMade(env.DB, localDate, spec.slug)) return;
    const ranAt = await getJobRanAt(env.DB, key);
    const age = ranAt === null ? STALE_CLAIM_MS : now.getTime() - Date.parse(ranAt);
    if (age < STALE_CLAIM_MS) return;
    await releaseJob(env.DB, key);
    if (!(await claim())) return;
  }
  try {
    if (!(await wasMade(env.DB, localDate, spec.slug))) {
      await createTask(env.DB, { title: spec.title, dueDate: localDate }, now);
      await markMade(env.DB, localDate, spec.slug, now);
    }
  } catch (error) {
    await releaseJob(env.DB, key);
    throw error;
  }
}

/** Close earlier unfinished copies and make sure today has exactly one open row. */
export async function ensureStandingTasks(runtime: Runtime, localDate: string): Promise<void> {
  const { env, now } = runtime;
  const open = await listOpenTasks(env.DB);
  const yesterday = addDays(localDate, -1);
  const missed: string[] = [];
  for (const spec of standingTasksFor(localDate)) {
    const matches = open.filter((task) => sameStandingTitle(task.title, spec.title));
    for (const old of matches) {
      if (old.dueDate !== null && old.dueDate < localDate) {
        if (old.dueDate === yesterday) missed.push(old.title);
        await expireTask(env.DB, old.id);
      }
    }
    const today = matches.filter((task) => task.dueDate === localDate);
    const undated = matches.filter((task) => task.dueDate === null);
    if (await wasMade(env.DB, localDate, spec.slug)) {
      if (today[0]) await expireExtras(env.DB, today[0], today.slice(1));
      continue;
    }
    const alreadyToday = (await listTasksDueOn(env.DB, localDate)).some(
      (task) => task.status !== "expired" && sameStandingTitle(task.title, spec.title),
    );
    if (today.length > 0 || alreadyToday) {
      await expireExtras(env.DB, today[0] ?? null, today.slice(1));
      await expireExtras(env.DB, today[0] ?? null, undated);
      await markMade(env.DB, localDate, spec.slug, now);
      continue;
    }
    const [adopt, ...rest] = undated;
    if (adopt) {
      const adopted = (await updateTask(env.DB, adopt.id, { dueDate: localDate })) ?? adopt;
      await expireExtras(env.DB, adopted, rest);
      await markMade(env.DB, localDate, spec.slug, now);
      continue;
    }
    await createStanding(runtime, localDate, spec);
  }
  if (missed.length > 0 && (await getSetting(env.DB, missedKey(localDate))) === null) {
    await setSetting(env.DB, missedKey(localDate), JSON.stringify(missed), now);
  }
}

/** Question for yesterday's closed standing tasks, if one is still waiting to be sent. */
export async function missedStandingQuestion(
  db: D1Database,
  localDate: string,
): Promise<string | null> {
  const raw = await getSetting(db, missedKey(localDate));
  if (raw === null) return null;
  let titles: string[];
  try {
    titles = JSON.parse(raw) as string[];
  } catch {
    return null;
  }
  if (titles.length === 0) return null;
  return titles.map((title) => `Hôm qua chưa xong ${title}. Vì sao?`).join("\n");
}

export async function clearMissedStanding(db: D1Database, localDate: string): Promise<void> {
  await deleteSetting(db, missedKey(localDate));
}

/** After deadlines move, keep a single open row of each standing title on that date. */
export async function dedupeStandingOn(db: D1Database, localDate: string): Promise<void> {
  const open = await listOpenTasks(db);
  for (const spec of standingTasksFor(localDate)) {
    const same = open.filter(
      (task) => sameStandingTitle(task.title, spec.title) && task.dueDate === localDate,
    );
    const [keeper, ...rest] = same;
    if (keeper) await expireExtras(db, keeper, rest);
  }
}
