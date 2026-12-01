// Lịch chạy job theo giờ Europe/Helsinki, dùng với cron 5 phút một lần.
//
//   thứ Hai–Sáu : check-in sáng WEEKDAY_MORNING_CHECKIN, check-in tối 21:00
//   thứ Bảy     : check-in sáng WEEKEND_MORNING_CHECKIN, check-in tối 21:00
//   Chủ nhật    : như thứ Bảy, thêm tóm tắt tuần 21:30 (sau check-in tối)
//
// Một job "đến giờ" khi giờ hẹn <= now <= giờ hẹn + 60 phút. Cron trễ hoặc mất vài lượt
// vẫn chạy được trong cửa sổ; quá cửa sổ thì bỏ, không chạy bù.
//
// Chống trùng: mỗi job có `key` duy nhất theo ngày local. `dueJobs` trả lại job ở mọi
// lượt cron trong cửa sổ, nên nơi gọi PHẢI `claimJob(db, job.key)` trước khi gửi
// (và `releaseJob` nếu gửi lỗi). Truyền `ranKeys` chỉ để lọc bớt, không thay claimJob.

import { DEFAULT_TIME_ZONE, localDateOf, startOfWeek, weekdayOf, zonedToUtc } from "./time";
import type { Weekday } from "./time";

export type JobKind = "checkin-morning" | "checkin-evening" | "weekly-summary";

export const JOB_WINDOW_MINUTES = 60;

/** Giờ check-in sáng "HH:MM" (giờ local). Cuối tuần tách riêng để dễ đổi. */
export const WEEKDAY_MORNING_CHECKIN = "08:00";
export const WEEKEND_MORNING_CHECKIN = "08:00";

export interface MorningTimes {
  weekday?: string;
  weekend?: string;
}

export interface ScheduleRule {
  kind: JobKind;
  hour: number;
  minute: number;
  weekdays: readonly Weekday[];
}

// "HH:MM" -> giờ, phút. Giờ phải trước 23:00 để cửa sổ chạy trễ đóng trước nửa đêm.
function clock(time: string): { hour: number; minute: number } {
  const match = /^([01]\d|2[0-2]):([0-5]\d)$/.exec(time);
  if (!match) throw new RangeError(`Invalid schedule time (HH:MM, before 23:00): ${time}`);
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

/** Bảng lịch, xếp theo giờ trong ngày; `dueJobs` giữ nguyên thứ tự này. */
export function buildSchedule(morning: MorningTimes = {}): ScheduleRule[] {
  const { weekday = WEEKDAY_MORNING_CHECKIN, weekend = WEEKEND_MORNING_CHECKIN } = morning;
  return [
    { kind: "checkin-morning", ...clock(weekday), weekdays: [1, 2, 3, 4, 5] },
    { kind: "checkin-morning", ...clock(weekend), weekdays: [6, 7] },
    { kind: "checkin-evening", hour: 21, minute: 0, weekdays: [1, 2, 3, 4, 5, 6, 7] },
    { kind: "weekly-summary", hour: 21, minute: 30, weekdays: [7] },
  ];
}

export const SCHEDULE: readonly ScheduleRule[] = buildSchedule();

export interface DueJob {
  kind: JobKind;
  /** Ví dụ "checkin-morning:2026-12-01". */
  key: string;
  /** Ngày local của giờ hẹn. */
  localDate: string;
  /** Thứ Hai của tuần chứa `localDate` (khoá của tóm tắt tuần). */
  weekStart: string;
  /** Giờ hẹn, UTC ISO. */
  scheduledAt: string;
  /** Số phút trễ so với giờ hẹn (làm tròn xuống). */
  lateMinutes: number;
}

export interface LastRunInfo {
  /** Các job key đã chạy. */
  ranKeys?: Iterable<string>;
}

export function jobKey(kind: JobKind, localDate: string): string {
  return `${kind}:${localDate}`;
}

export function dueJobs(
  now: Date,
  lastRunInfo: LastRunInfo = {},
  timeZone: string = DEFAULT_TIME_ZONE,
  schedule: readonly ScheduleRule[] = SCHEDULE,
): DueJob[] {
  // Mọi cửa sổ đều đóng trước nửa đêm nên chỉ cần xét ngày hôm nay.
  const today = localDateOf(now, timeZone);
  const weekday = weekdayOf(today);
  const ran = new Set(lastRunInfo.ranKeys ?? []);
  const jobs: DueJob[] = [];
  for (const rule of schedule) {
    if (!rule.weekdays.includes(weekday)) continue;
    const scheduledAt = zonedToUtc(today, rule.hour, rule.minute, timeZone);
    const lateMs = now.getTime() - scheduledAt.getTime();
    if (lateMs < 0 || lateMs > JOB_WINDOW_MINUTES * 60_000) continue;
    const key = jobKey(rule.kind, today);
    if (ran.has(key)) continue;
    jobs.push({
      kind: rule.kind,
      key,
      localDate: today,
      weekStart: startOfWeek(today),
      scheduledAt: scheduledAt.toISOString(),
      lateMinutes: Math.floor(lateMs / 60_000),
    });
  }
  return jobs;
}
