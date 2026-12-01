// Đổi giữa giờ local (IANA) và UTC bằng Intl. Task 028 sẽ thống nhất với src/logic/time.ts.

/** "YYYY-MM-DD HH:MM" theo múi giờ. */
export function formatLocalDateTime(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

/** Cộng số ngày vào ngày YYYY-MM-DD. */
export function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** Độ lệch (ms) của múi giờ so với UTC tại một thời điểm tròn phút. */
function offsetAt(utcMs: number, timeZone: string): number {
  const local = formatLocalDateTime(new Date(utcMs), timeZone);
  return Date.parse(`${local.replace(" ", "T")}:00Z`) - utcMs;
}

/**
 * Giờ local ("YYYY-MM-DD", "HH:MM") sang thời điểm UTC.
 * Giờ bị nhảy qua khi vào giờ mùa hè được đẩy tới sau; giờ lặp lại khi ra khỏi
 * giờ mùa hè lấy lần đầu. Ném RangeError nếu ngày hoặc giờ không hợp lệ.
 */
export function localTimeToUtc(date: string, time: string, timeZone: string): Date {
  const clock = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time);
  const wall = clock
    ? Date.parse(`${date}T${clock[1]!.padStart(2, "0")}:${clock[2]}:00Z`)
    : Number.NaN;
  if (Number.isNaN(wall) || !new Date(wall).toISOString().startsWith(date)) {
    throw new RangeError(`Invalid local date or time: ${date} ${time}`);
  }
  const day = 86_400_000;
  const before = offsetAt(wall - day, timeZone);
  const after = offsetAt(wall + day, timeZone);
  const matches = [wall - before, wall - after].filter(
    (utc) => utc + offsetAt(utc, timeZone) === wall,
  );
  return new Date(matches.length > 0 ? Math.min(...matches) : wall - before);
}
