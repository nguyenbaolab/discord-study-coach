// Kiểm tra và chuẩn hoá giá trị trước khi ghi, để so sánh chuỗi trong SQL luôn đúng.

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2})$/i;

/** Ném RangeError nếu không phải ngày YYYY-MM-DD có thật trên lịch. */
export function assertLocalDate(value: string): string {
  if (LOCAL_DATE.test(value)) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)) {
      return value;
    }
  }
  throw new RangeError(`Invalid local date (expected YYYY-MM-DD): ${value}`);
}

/**
 * Đổi mốc thời gian về UTC ISO (YYYY-MM-DDTHH:MM:SS.sssZ).
 * Chuỗi phải có "Z" hoặc offset, tránh hiểu nhầm giờ local thành giờ UTC.
 */
export function toUtcIso(value: string | Date): string {
  if (typeof value === "string" && !HAS_ZONE.test(value)) {
    throw new RangeError(`Timestamp needs "Z" or a UTC offset: ${value}`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid timestamp: ${String(value)}`);
  }
  return date.toISOString();
}

/** Giới hạn số dòng trả về: số nguyên dương. */
export function assertLimit(value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`Limit must be a positive integer: ${value}`);
  }
  return value;
}

/** Dùng cho câu lệnh luôn trả về đúng một dòng (INSERT ... RETURNING). */
export function requireRow<T>(row: T | null): T {
  if (row === null) {
    throw new Error("Statement returned no row");
  }
  return row;
}
