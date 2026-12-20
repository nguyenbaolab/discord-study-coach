// The task she agreed to finish, asked about in the next progress question.
import { deleteSetting, getSetting, setSetting } from "../db/settings";
import { getTask } from "../db/tasks";
import type { CommittedTask } from "../logic/progress-messages";
import { localDateOf } from "../logic/time";

const KEY = "progress_commitment";

interface StoredCommitment {
  taskId: number;
  title: string;
  finishAt: string;
  finishLabel: string;
}

export async function saveCommitment(
  db: D1Database,
  commitment: StoredCommitment,
  now: Date,
): Promise<void> {
  await setSetting(db, KEY, JSON.stringify(commitment), now);
}

/** The open committed task, or null. A finished, missing, or previous-day commitment is cleared. */
export async function activeCommitment(
  db: D1Database,
  now: Date,
  timeZone: string,
): Promise<CommittedTask | null> {
  const raw = await getSetting(db, KEY);
  if (raw === null) return null;
  let stored: StoredCommitment;
  try {
    stored = JSON.parse(raw) as StoredCommitment;
  } catch {
    await deleteSetting(db, KEY);
    return null;
  }
  const task = await getTask(db, stored.taskId);
  const finishAt = new Date(stored.finishAt);
  const stale =
    !Number.isFinite(finishAt.getTime()) || localDateOf(finishAt, timeZone) < localDateOf(now, timeZone);
  if (!task || task.status !== "open" || stale) {
    await deleteSetting(db, KEY);
    return null;
  }
  return { id: task.id, title: task.title, finishLabel: stored.finishLabel };
}

export async function clearCommitment(db: D1Database, taskId: number): Promise<void> {
  const raw = await getSetting(db, KEY);
  if (raw === null) return;
  try {
    const stored = JSON.parse(raw) as StoredCommitment;
    if (stored.taskId === taskId) await deleteSetting(db, KEY);
  } catch {
    await deleteSetting(db, KEY);
  }
}

/** Forget the commitment whatever task it names, e.g. after a reset. */
export async function dropCommitment(db: D1Database): Promise<void> {
  await deleteSetting(db, KEY);
}
