// Đổi giờ giữa UTC và múi giờ IANA (mặc định Europe/Helsinki) chỉ bằng Intl.
// "Ngày local" luôn là chuỗi YYYY-MM-DD; cộng trừ ngày làm trên lịch nên không dính DST.

import { assertLocalDate } from "../db/values";
import { toLocalDate } from "../time";

export const DEFAULT_TIME_ZONE = "Europe/Helsinki";

/** Thứ theo ISO: 1 = thứ Hai ... 7 = Chủ nhật. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface LocalDateTime {
  /** YYYY-MM-DD. */
  date: string;
  hour: number;
  minute: number;
  second: number;
  weekday: Weekday;
  /** Số phút tính từ 00:00 theo đồng hồ treo tường. */
  minutesOfDay: number;
}

const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Ngày local của một thời điểm. */
export function localDateOf(at: Date, timeZone: string = DEFAULT_TIME_ZONE): string {
  return toLocalDate(at, timeZone);
}

/** UTC -> ngày giờ trên đồng hồ ở múi giờ đó. */
export function toLocalDateTime(at: Date, timeZone: string = DEFAULT_TIME_ZONE): LocalDateTime {
  const parts = formatterFor(timeZone).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  return {
    date,
    hour,
    minute,
    second: Number(get("second")),
    weekday: weekdayOf(date),
    minutesOfDay: hour * 60 + minute,
  };
}

// Mốc UTC 00:00 của một ngày lịch, chỉ dùng để tính toán trên lịch.
function dayStartMs(date: string): number {
  return Date.parse(`${assertLocalDate(date)}T00:00:00Z`);
}

// Chênh lệch (ms) giữa đồng hồ local và UTC tại một thời điểm tròn giây.
function offsetMsAt(instantMs: number, timeZone: string): number {
  const local = toLocalDateTime(new Date(instantMs), timeZone);
  const wallMs = dayStartMs(local.date) + (local.minutesOfDay * 60 + local.second) * 1000;
  return wallMs - instantMs;
}

/**
 * Giờ local -> UTC. Hai trường hợp quanh ngày đổi giờ:
 * - Giờ lặp lại (cuối tháng 10, 03:00–03:59 có hai lần): lấy lần ĐẦU (còn giờ mùa hè).
 * - Giờ không tồn tại (cuối tháng 3, 03:00–03:59 bị nhảy qua): đẩy tới trước một giờ,
 *   ví dụ 03:30 thành 04:30.
 */
export function zonedToUtc(
  date: string,
  hour: number,
  minute = 0,
  timeZone: string = DEFAULT_TIME_ZONE,
): Date {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new RangeError(`hour must be 0-23: ${hour}`);
  }
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new RangeError(`minute must be 0-59: ${minute}`);
  }
  const wallMs = dayStartMs(date) + (hour * 60 + minute) * 60_000;
  // Một ngày trước và sau đủ để thấy cả hai offset nếu có đổi giờ ở giữa.
  const before = offsetMsAt(wallMs - DAY_MS, timeZone);
  const after = offsetMsAt(wallMs + DAY_MS, timeZone);
  const matches = [wallMs - before, wallMs - after].filter(
    (instant) => instant + offsetMsAt(instant, timeZone) === wallMs,
  );
  return new Date(matches.length > 0 ? Math.min(...matches) : wallMs - before);
}

export function addDays(date: string, days: number): string {
  return new Date(dayStartMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Số ngày lịch từ `from` đến `to` (âm nếu `to` đứng trước). */
export function diffDays(from: string, to: string): number {
  return Math.round((dayStartMs(to) - dayStartMs(from)) / DAY_MS);
}

export function weekdayOf(date: string): Weekday {
  const sundayFirst = new Date(dayStartMs(date)).getUTCDay();
  return (sundayFirst === 0 ? 7 : sundayFirst) as Weekday;
}

/** Thứ Hai của tuần chứa `date`. */
export function startOfWeek(date: string): string {
  return addDays(date, 1 - weekdayOf(date));
}

export function isWeekend(date: string): boolean {
  return weekdayOf(date) >= 6;
}
