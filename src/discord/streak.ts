// Bản streak tối giản cho /streak; task 028 sẽ thống nhất với src/logic.
import { addDays } from "./parse";

export interface Streak {
  /** Số ngày liên tiếp tính đến hôm nay, hoặc đến hôm qua nếu hôm nay chưa có hoạt động. */
  days: number;
  activeToday: boolean;
}

/** `activeDates`: các ngày local YYYY-MM-DD có check-in hoặc xong việc. */
export function computeStreak(activeDates: Iterable<string>, today: string): Streak {
  const active = new Set(activeDates);
  const activeToday = active.has(today);
  let day = activeToday ? today : addDays(today, -1);
  let days = 0;
  while (active.has(day)) {
    days++;
    day = addDays(day, -1);
  }
  return { days, activeToday };
}
