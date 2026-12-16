// The task she agreed to finish, asked about in the next progress question.
import { deleteSetting, getSetting, setSetting } from "../db/settings";
import { getTask } from "../db/tasks";
import type { CommittedTask } from "../logic/progress-messages";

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

/** The open committed task, or null. A finished or missing task clears the setting. */
export async function activeCommitment(db: D1Database): Promise<CommittedTask | null> {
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
  if (!task || task.status !== "open") {
    await deleteSetting(db, KEY);
    return null;
  }
  return { id: task.id, title: task.title, finishLabel: stored.finishLabel };
}

export async function clearCommitment(db: D1Database, taskId: number): Promise<void> {
  const current = await activeCommitment(db);
  if (current?.id === taskId) await deleteSetting(db, KEY);
}
