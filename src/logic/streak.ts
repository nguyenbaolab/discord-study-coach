// Đếm ngày hoạt động. Chỉ đếm, không phạt.

import { assertLocalDate } from "../db/values";
import { DEFAULT_TIME_ZONE, addDays, diffDays, localDateOf, startOfWeek } from "./time";

export interface StreakStats {
  /** Chuỗi ngày liên tiếp đến hôm nay; hôm nay chưa có hoạt động thì tính đến hôm qua. */
  current: number;
  longest: number;
  /** Số ngày hoạt động từ thứ Hai tuần này đến hôm nay. */
  activeDaysThisWeek: number;
  activeToday: boolean;
}

/**
 * `activityDates`: ngày local có hoạt động (từ `listActivityDates`), thứ tự bất kỳ,
 * trùng được. Ngày sau hôm nay bị bỏ qua.
 */
export function computeStreak(
  activityDates: Iterable<string>,
  now: Date,
  timeZone: string = DEFAULT_TIME_ZONE,
): StreakStats {
  const today = localDateOf(now, timeZone);
  const days = new Set<string>();
  for (const date of activityDates) {
    if (assertLocalDate(date) <= today) days.add(date);
  }

  const activeToday = days.has(today);
  let current = 0;
  let cursor = activeToday ? today : addDays(today, -1);
  while (days.has(cursor)) {
    current += 1;
    cursor = addDays(cursor, -1);
  }

  let longest = 0;
  let run = 0;
  let previous: string | undefined;
  for (const date of [...days].sort()) {
    run = previous !== undefined && diffDays(previous, date) === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = date;
  }

  const weekStart = startOfWeek(today);
  const activeDaysThisWeek = [...days].filter((date) => date >= weekStart).length;

  return { current, longest, activeDaysThisWeek, activeToday };
}
