// Định dạng và đọc giờ local cho tool của AI; việc đổi múi giờ nằm ở src/logic/time.ts.
import { toLocalDateTime, zonedToUtc } from "../logic/time";

export { addDays } from "../logic/time";

const pad = (value: number): string => String(value).padStart(2, "0");

/** "YYYY-MM-DD HH:MM" theo múi giờ. */
export function formatLocalDateTime(at: Date, timeZone: string): string {
  const local = toLocalDateTime(at, timeZone);
  return `${local.date} ${pad(local.hour)}:${pad(local.minute)}`;
}

/**
 * Giờ local ("YYYY-MM-DD", "HH:MM") sang thời điểm UTC; quy tắc ngày đổi giờ xem
 * `zonedToUtc`. Ném RangeError nếu ngày hoặc giờ không hợp lệ.
 */
export function localTimeToUtc(date: string, time: string, timeZone: string): Date {
  const clock = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!clock) throw new RangeError(`Invalid local date or time: ${date} ${time}`);
  return zonedToUtc(date, Number(clock[1]), Number(clock[2]), timeZone);
}
