// A persisted pause stops proactive progress checks and overdue reminders.
import { deleteSetting, getSetting, setSetting } from "../db/settings";
import { listOpenTasks, updateTask } from "../db/tasks";
import { addDays, localDateOf, toLocalDateTime, zonedToUtc } from "../logic/time";
import { dedupeStandingOn } from "./standing";

const KEY = "schedule_pause";
const DAY_MS = 24 * 60 * 60_000;

export type PauseKind = "sick" | "crisis";

export interface SchedulePause {
  kind: PauseKind;
  /** UTC ISO. Progress checks stay off while now < until. */
  until: string;
}

export interface PauseClock {
  db: D1Database;
  now: Date;
  timeZone: string;
}

export async function getActivePause(clock: PauseClock): Promise<SchedulePause | null> {
  const raw = await getSetting(clock.db, KEY);
  if (raw === null) return null;
  let pause: SchedulePause;
  try {
    pause = JSON.parse(raw) as SchedulePause;
  } catch {
    await deleteSetting(clock.db, KEY);
    return null;
  }
  if (!pause.until || Date.parse(pause.until) <= clock.now.getTime()) {
    await deleteSetting(clock.db, KEY);
    return null;
  }
  return pause;
}

/**
 * Move every unsent reminder that falls inside the pause to the same wall time on the
 * first day after it, so nothing piles up and goes out when the pause lifts.
 */
export async function postponeHeldReminders(clock: PauseClock, until: string): Promise<void> {
  const end = Date.parse(until);
  for (const task of await listOpenTasks(clock.db)) {
    if (task.remindAt === null || task.remindSentAt !== null) continue;
    if (Date.parse(task.remindAt) >= end) continue;
    const { hour, minute } = toLocalDateTime(new Date(task.remindAt), clock.timeZone);
    let date = localDateOf(new Date(end), clock.timeZone);
    let next = zonedToUtc(date, hour, minute, clock.timeZone);
    if (next.getTime() < end) {
      date = addDays(date, 1);
      next = zonedToUtc(date, hour, minute, clock.timeZone);
    }
    await updateTask(clock.db, task.id, { remindAt: next });
  }
}

/**
 * Sick: rest of the local day, and every open deadline that is today or earlier
 * moves to tomorrow. Crisis: 24 hours, deadlines stay put.
 * Either way, reminders due inside the pause move to a later day.
 * A later sick report must not shorten an active crisis or move deadlines during it.
 */
export async function startPause(
  clock: PauseClock,
  kind: PauseKind,
  today: string,
): Promise<SchedulePause & { moved: number }> {
  const existing = await getActivePause(clock);
  const proposed =
    kind === "sick"
      ? zonedToUtc(addDays(today, 1), 0, 0, clock.timeZone)
      : new Date(clock.now.getTime() + DAY_MS);
  const crisisActive = existing?.kind === "crisis";
  const resultKind: PauseKind = crisisActive || kind === "crisis" ? "crisis" : kind;
  let until = proposed;
  if (existing && Date.parse(existing.until) > until.getTime()) {
    until = new Date(existing.until);
  }
  const pause: SchedulePause = { kind: resultKind, until: until.toISOString() };
  await setSetting(clock.db, KEY, JSON.stringify(pause), clock.now);
  await postponeHeldReminders(clock, pause.until);
  if (kind !== "sick" || crisisActive) return { ...pause, moved: 0 };

  const tomorrow = addDays(today, 1);
  let moved = 0;
  for (const task of await listOpenTasks(clock.db)) {
    if (task.dueDate !== null && task.dueDate <= today) {
      await updateTask(clock.db, task.id, { dueDate: tomorrow });
      moved += 1;
    }
  }
  await dedupeStandingOn(clock.db, tomorrow);
  return { ...pause, moved };
}
