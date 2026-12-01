// Cách hiển thị ngày giờ và việc trong câu trả lời.
import type { Task } from "../db";
import { toLocalDate } from "../time";
import { addDays, weekdayOf } from "./parse";
import { truncate } from "./text";

const WEEKDAY_NAMES = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

/** "T6 04/12"; thêm năm nếu khác năm của `today`. */
export function formatDate(date: string, today: string): string {
  const [year, month, day] = date.split("-");
  const suffix = date.slice(0, 4) === today.slice(0, 4) ? "" : `/${year}`;
  return `${WEEKDAY_NAMES[weekdayOf(date)]} ${day}/${month}${suffix}`;
}

function formatDue(due: string, today: string): string {
  if (due === today) return "hạn hôm nay";
  if (due === addDays(today, 1)) return "hạn ngày mai";
  if (due < today) return `hạn ${formatDate(due, today)} (đã qua)`;
  return `hạn ${formatDate(due, today)}`;
}

export function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} phút`;
  return rest === 0 ? `${hours} giờ` : `${hours} giờ ${rest} phút`;
}

const COMPLEXITY_NAMES = { 1: "dễ", 2: "vừa", 3: "khó" } as const;

export function formatRemindAt(remindAt: string, today: string, timeZone: string): string {
  const at = new Date(remindAt);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
  const date = toLocalDate(at, timeZone);
  return `${time} ${date === today ? "hôm nay" : formatDate(date, today)}`;
}

/** Một dòng mô tả việc: "`#3` Đọc chương 2 · hạn ngày mai · 30 phút · vừa". */
export function formatTaskLine(task: Task, today: string, timeZone: string): string {
  const parts = [`\`#${task.id}\` ${truncate(task.title, 200)}`];
  if (task.dueDate) parts.push(formatDue(task.dueDate, today));
  if (task.estimateMinutes) parts.push(formatDuration(task.estimateMinutes));
  if (task.complexity) parts.push(COMPLEXITY_NAMES[task.complexity]);
  if (task.remindAt && !task.remindSentAt) {
    parts.push(`⏰ ${formatRemindAt(task.remindAt, today, timeZone)}`);
  }
  return parts.join(" · ");
}
