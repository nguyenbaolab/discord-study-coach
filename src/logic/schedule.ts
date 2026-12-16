// Local schedule for a 5-minute cron. Europe/Helsinki, including DST.
//
//   every day : 09:00 day lock (checkin-morning), progress at 12:00, 15:00, 18:00
//   every day : 21:00 progress merged with the evening check-in
//   Sunday    : weekly summary at 21:30, after the 21:00 message
//
// A job is due when scheduledAt <= now <= scheduledAt + window. The default window
// is 60 minutes. The 12:00 progress check uses a 14-minute window so a failed send
// or a cron a few minutes late can retry, and nothing about that question goes
// out after 12:14.
// Lunch quiet is [12:00, 14:00). The 12:00 progress message is the exception.
// Other automatic sends in that span wait until 14:00. Replies to her messages
// are not scheduled jobs and are not blocked here.
//
// Callers must claimJob(db, job.key) before sending. ranKeys is only a filter.

import { DEFAULT_TIME_ZONE, localDateOf, startOfWeek, toLocalDateTime, weekdayOf, zonedToUtc } from "./time";
import type { Weekday } from "./time";

export type JobKind = "checkin-morning" | "progress" | "checkin-evening" | "weekly-summary";

export const JOB_WINDOW_MINUTES = 60;
/** Covers the 12:00, 12:05 and 12:10 ticks. 12:15 is outside this window. */
export const NOON_PROGRESS_WINDOW_MINUTES = 14;

export const LUNCH_START_MINUTES = 12 * 60;
export const LUNCH_END_MINUTES = 14 * 60;

/** Day-lock time "HH:MM". Weekend stays a separate constant so it can move alone. */
export const WEEKDAY_MORNING_CHECKIN = "09:00";
export const WEEKEND_MORNING_CHECKIN = "09:00";

const EVERY_DAY: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 7];

export interface MorningTimes {
  weekday?: string;
  weekend?: string;
}

export interface ScheduleRule {
  kind: JobKind;
  hour: number;
  minute: number;
  weekdays: readonly Weekday[];
  windowMinutes: number;
}

// "HH:MM" -> hour, minute. Must be before 23:00 so a late window still ends before midnight.
function clock(time: string): { hour: number; minute: number } {
  const match = /^([01]\d|2[0-2]):([0-5]\d)$/.exec(time);
  if (!match) throw new RangeError(`Invalid schedule time (HH:MM, before 23:00): ${time}`);
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

export function slotLabel(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * Clock for one cron event. A run a few minutes late keeps the scheduled slot so
 * the noon question can still retry. A run later than that uses wall time, so a
 * stale 12:00 event does not speak deep into the lunch break.
 */
export function scheduledClock(scheduledTime: number, now: Date): Date {
  const scheduled = new Date(scheduledTime);
  const drift = now.getTime() - scheduled.getTime();
  const slack = NOON_PROGRESS_WINDOW_MINUTES * 60_000;
  if (Number.isFinite(scheduled.getTime()) && drift >= 0 && drift <= slack) return scheduled;
  return now;
}

/** True from 12:00 inclusive until 14:00 exclusive. */
export function isLunchQuiet(now: Date, timeZone: string = DEFAULT_TIME_ZONE): boolean {
  const { minutesOfDay } = toLocalDateTime(now, timeZone);
  return minutesOfDay >= LUNCH_START_MINUTES && minutesOfDay < LUNCH_END_MINUTES;
}

/** Schedule table, ordered through the day. dueJobs keeps this order. */
export function buildSchedule(morning: MorningTimes = {}): ScheduleRule[] {
  const { weekday = WEEKDAY_MORNING_CHECKIN, weekend = WEEKEND_MORNING_CHECKIN } = morning;
  const progress = (time: string, windowMinutes: number): ScheduleRule => ({
    kind: "progress",
    ...clock(time),
    weekdays: EVERY_DAY,
    windowMinutes,
  });
  return [
    {
      kind: "checkin-morning",
      ...clock(weekday),
      weekdays: [1, 2, 3, 4, 5],
      windowMinutes: JOB_WINDOW_MINUTES,
    },
    {
      kind: "checkin-morning",
      ...clock(weekend),
      weekdays: [6, 7],
      windowMinutes: JOB_WINDOW_MINUTES,
    },
    progress("12:00", NOON_PROGRESS_WINDOW_MINUTES),
    progress("15:00", JOB_WINDOW_MINUTES),
    progress("18:00", JOB_WINDOW_MINUTES),
    {
      kind: "checkin-evening",
      hour: 21,
      minute: 0,
      weekdays: EVERY_DAY,
      windowMinutes: JOB_WINDOW_MINUTES,
    },
    {
      kind: "weekly-summary",
      hour: 21,
      minute: 30,
      weekdays: [7],
      windowMinutes: JOB_WINDOW_MINUTES,
    },
  ];
}

export const SCHEDULE: readonly ScheduleRule[] = buildSchedule();

export interface DueJob {
  kind: JobKind;
  /** "checkin-morning:2026-12-01:09:00" or "progress:2026-12-01:12:00". */
  key: string;
  /** Local date of the scheduled time. */
  localDate: string;
  /** Monday of the week containing localDate (weekly summary key). */
  weekStart: string;
  /** "HH:MM" local. */
  slot: string;
  /** Scheduled instant, UTC ISO. */
  scheduledAt: string;
  /** Minutes late, floored. */
  lateMinutes: number;
}

export interface LastRunInfo {
  /** Job keys that already ran. */
  ranKeys?: Iterable<string>;
}

export function jobKey(kind: JobKind, localDate: string, slot?: string): string {
  if (kind === "progress" || kind === "checkin-morning") {
    if (slot === undefined) throw new RangeError(`${kind} jobs need a slot`);
    return `${kind}:${localDate}:${slot}`;
  }
  return `${kind}:${localDate}`;
}

export function dueJobs(
  now: Date,
  lastRunInfo: LastRunInfo = {},
  timeZone: string = DEFAULT_TIME_ZONE,
  schedule: readonly ScheduleRule[] = SCHEDULE,
): DueJob[] {
  // Every window closes before midnight, so only today can be due.
  const today = localDateOf(now, timeZone);
  const weekday = weekdayOf(today);
  const ran = new Set(lastRunInfo.ranKeys ?? []);
  const jobs: DueJob[] = [];
  for (const rule of schedule) {
    if (!rule.weekdays.includes(weekday)) continue;
    const scheduledAt = zonedToUtc(today, rule.hour, rule.minute, timeZone);
    const lateMs = now.getTime() - scheduledAt.getTime();
    if (lateMs < 0 || lateMs > rule.windowMinutes * 60_000) continue;
    const slot = slotLabel(rule.hour, rule.minute);
    const key = jobKey(rule.kind, today, slot);
    if (ran.has(key)) continue;
    jobs.push({
      kind: rule.kind,
      key,
      localDate: today,
      weekStart: startOfWeek(today),
      slot,
      scheduledAt: scheduledAt.toISOString(),
      lateMinutes: Math.floor(lateMs / 60_000),
    });
  }
  return jobs;
}
