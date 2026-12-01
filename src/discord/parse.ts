// Đọc giá trị người dùng gõ vào slash command. Hàm thuần; trả null nếu không hiểu.
import { foldVietnamese } from "../db/text";
import { toLocalDate } from "../time";

const MAX_ESTIMATE_MINUTES = 10_000;

const WEEKDAYS: Record<string, number> = {
  "2": 1,
  hai: 1,
  "3": 2,
  ba: 2,
  "4": 3,
  tu: 3,
  "5": 4,
  nam: 4,
  "6": 5,
  sau: 5,
  "7": 6,
  bay: 6,
};

function normalize(input: string): string {
  return foldVietnamese(input).trim().replace(/\s+/g, " ");
}

/** Cộng số ngày vào ngày YYYY-MM-DD (tính trên lịch, không dính múi giờ). */
export function addDays(localDate: string, days: number): string {
  const date = new Date(`${localDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** 0 = Chủ nhật … 6 = thứ Bảy. */
export function weekdayOf(localDate: string): number {
  return new Date(`${localDate}T00:00:00Z`).getUTCDay();
}

function isRealDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/**
 * Hạn: "YYYY-MM-DD", "hôm nay", "mai", "mốt"/"ngày kia", "thứ 2".."thứ 7" (cả "thứ sáu", "t6"),
 * "chủ nhật"/"cn". Không phân biệt hoa thường và dấu. Tên thứ luôn là lần tới *sau* `today`.
 * Ngày viết đủ được trả về kể cả khi đã qua; người gọi tự quyết định.
 */
export function parseDue(input: string, today: string): string | null {
  const text = normalize(input);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return isRealDate(text) ? text : null;
  if (text === "hom nay" || text === "nay") return today;
  if (text === "mai" || text === "ngay mai") return addDays(today, 1);
  if (text === "mot" || text === "ngay mot" || text === "ngay kia") return addDays(today, 2);

  let target: number | undefined;
  if (text === "chu nhat" || text === "cn") {
    target = 0;
  } else {
    const match = /^(?:thu ?|t)([2-7]|hai|ba|tu|nam|sau|bay)$/.exec(text);
    if (match) target = WEEKDAYS[match[1]!];
  }
  if (target === undefined) return null;
  const ahead = (target - weekdayOf(today) + 7) % 7;
  return addDays(today, ahead === 0 ? 7 : ahead);
}

export interface ClockTime {
  hour: number;
  minute: number;
}

/** Giờ "HH:MM" (24 giờ); chấp nhận thêm "9:05", "15h", "15h30". */
export function parseTime(input: string): ClockTime | null {
  const match = /^(\d{1,2})(?::(\d{2})|h(\d{2})?)$/.exec(normalize(input));
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? match[3] ?? 0);
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

/** Thời gian ước tính ra phút: "45", "30p", "30 phút", "2h", "1h30", "1,5 giờ", "2 tiếng". */
export function parseEstimate(input: string): number | null {
  const text = normalize(input).replace(/ /g, "");
  let minutes: number;
  const onlyMinutes = /^(\d+)(?:p|ph|phut|m|min)?$/.exec(text);
  if (onlyMinutes) {
    minutes = Number(onlyMinutes[1]);
  } else {
    const hours = /^(\d+(?:[.,]\d+)?)(?:h|g|gio|tieng)(?:(\d{1,2})(?:p|ph|phut|m)?)?$/.exec(text);
    if (!hours) return null;
    const extra = Number(hours[2] ?? 0);
    // "1,5h30" không có nghĩa rõ ràng.
    if (hours[2] !== undefined && (/[.,]/.test(hours[1]!) || extra > 59)) return null;
    minutes = Math.round(Number(hours[1]!.replace(",", ".")) * 60) + extra;
  }
  return minutes >= 1 && minutes <= MAX_ESTIMATE_MINUTES ? minutes : null;
}

/** Giờ trên đồng hồ local của một thời điểm, quy thành mili giây "giả UTC" để so sánh. */
function wallClockMs(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(at));
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  const date = toLocalDate(new Date(at), timeZone);
  return Date.parse(`${date}T00:00:00Z`) + (get("hour") * 60 + get("minute")) * 60_000;
}

/**
 * Đổi ngày + giờ local sang thời điểm UTC, tính cả giờ mùa hè.
 * Giờ bị lặp (lùi đồng hồ) lấy lần đầu; giờ không tồn tại (vặn tới) bị đẩy về sau đúng khoảng nhảy.
 */
export function localToUtc(localDate: string, time: ClockTime, timeZone: string): Date {
  const wanted = Date.parse(`${localDate}T00:00:00Z`) + (time.hour * 60 + time.minute) * 60_000;
  const offsetAt = (at: number): number => wallClockMs(at, timeZone) - at;
  const before = wanted - offsetAt(wanted - 86_400_000);
  const after = wanted - offsetAt(wanted + 86_400_000);
  const valid = [before, after].filter((at) => wallClockMs(at, timeZone) === wanted);
  return new Date(valid.length > 0 ? Math.min(...valid) : before);
}
