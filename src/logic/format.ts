// Định dạng chữ dùng chung cho bảng việc, tin nhắc và ngữ cảnh.

import type { Task } from "../db/tasks";
import { weekdayOf } from "./time";

/** Giới hạn độ dài một tin nhắn Discord. */
export const DISCORD_MESSAGE_LIMIT = 2000;

const SHORT_WEEKDAYS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"] as const;
const LONG_WEEKDAYS = [
  "thứ Hai",
  "thứ Ba",
  "thứ Tư",
  "thứ Năm",
  "thứ Sáu",
  "thứ Bảy",
  "Chủ nhật",
] as const;

/** Gộp mọi khoảng trắng (kể cả xuống dòng) thành một dấu cách. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Cắt còn tối đa `max` ký tự (UTF-16), thêm "…" nếu bị cắt; không cắt đôi emoji. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return "";
  let head = text.slice(0, max - 1);
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  return `${head.trimEnd()}…`;
}

export function weekdayName(date: string): string {
  return LONG_WEEKDAYS[weekdayOf(date) - 1]!;
}

/** "2026-12-02" -> "T4 02/12". */
export function formatShortDate(date: string): string {
  return `${SHORT_WEEKDAYS[weekdayOf(date) - 1]!} ${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

/** 90 -> "~1 giờ 30 phút". */
export function formatEstimate(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `~${rest} phút`;
  return rest === 0 ? `~${hours} giờ` : `~${hours} giờ ${rest} phút`;
}

/** Ước tính và độ phức tạp, chỉ những gì đang có. */
export function effortParts(task: Pick<Task, "estimateMinutes" | "complexity">): string[] {
  const parts: string[] = [];
  if (task.estimateMinutes !== null) parts.push(formatEstimate(task.estimateMinutes));
  if (task.complexity !== null) parts.push(`độ phức tạp ${task.complexity}/3`);
  return parts;
}

/** Hạn sớm trước, không hạn xếp cuối, cùng hạn thì theo id (giống thứ tự của lớp db). */
export function compareByDue(
  a: Pick<Task, "id" | "dueDate">,
  b: Pick<Task, "id" | "dueDate">,
): number {
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate === null) return 1;
    if (b.dueDate === null) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  return a.id - b.id;
}
