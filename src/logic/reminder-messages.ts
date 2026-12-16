// Fixed reminder lines. No model call. Direct, not sarcastic.

import {
  DISCORD_MESSAGE_LIMIT,
  effortParts,
  formatShortDate,
  oneLine,
  truncate,
} from "./format";
import type { Reminder, ReminderKind } from "./reminders";
import { DEFAULT_TIME_ZONE, localDateOf } from "./time";

const MAX_TITLE = 150;

export const REMINDER_TEMPLATES: Readonly<Record<ReminderKind, readonly string[]>> = {
  custom: [
    "Đến giờ đã hẹn:",
    "Nhắc đúng giờ đã đặt:",
    "Đúng giờ. Việc cần làm:",
    "Giờ đã chốt. Bắt đầu:",
  ],
  dueMorning: [
    "Hôm nay đến hạn:",
    "Việc hạn trong hôm nay:",
    "Đến hạn hôm nay, làm trong ngày:",
    "Hạn hôm nay:",
  ],
  dueEve: [
    "Ngày mai đến hạn:",
    "Hạn ngày mai:",
    "Việc đến hạn ngày mai:",
    "Sắp đến hạn, ngày mai:",
  ],
  overdue: [
    "Đã quá hạn. Nói lý do, hoặc chốt giờ xong:",
    "Quá hạn. Chưa xong thì chia nhỏ và chốt giờ:",
    "Việc dưới đây quá hạn. Báo lý do và giờ xong:",
    "Quá hạn. Làm tiếp hoặc dời hạn, rồi báo giờ:",
  ],
};

// Thứ tự các nhóm trong tin gộp.
const KIND_ORDER: readonly ReminderKind[] = ["custom", "dueMorning", "dueEve", "overdue"];

// FNV-1a, đủ để rải đều biến thể và luôn cho cùng kết quả.
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    value = Math.imul(value ^ text.charCodeAt(i), 0x01000193);
  }
  return value >>> 0;
}

/** Câu mở đầu, tất định theo loại nhắc, id việc và ngày local. */
export function pickReminderTemplate(kind: ReminderKind, taskId: number, localDate: string): string {
  const variants = REMINDER_TEMPLATES[kind];
  return variants[hash(`${kind}:${taskId}:${localDate}`) % variants.length]!;
}

function reminderLine({ task, kind }: Reminder): string {
  // Nhắc theo ngày đã nói rõ hạn trong câu mở đầu.
  const showDue = (kind === "custom" || kind === "overdue") && task.dueDate !== null;
  const due = showDue ? [`hạn ${formatShortDate(task.dueDate!)}`] : [];
  const parts = [...due, ...effortParts(task)];
  const details = parts.length > 0 ? ` — ${parts.join(" · ")}` : "";
  return `• #${task.id} ${truncate(oneLine(task.title), MAX_TITLE)}${details}`;
}

/**
 * Gộp mọi lời nhắc của một lượt thành một tin, nhóm theo loại. Chỉ tách thành nhiều tin
 * khi vượt 2000 ký tự, và không bao giờ bỏ sót việc (để bật cờ cho đúng).
 * Mảng rỗng nếu không có gì để gửi.
 */
export function renderReminderMessages(
  reminders: readonly Reminder[],
  now: Date,
  timeZone: string = DEFAULT_TIME_ZONE,
): string[] {
  const today = localDateOf(now, timeZone);
  const messages: string[] = [];
  let current = "";
  for (const kind of KIND_ORDER) {
    const group = reminders.filter((r) => r.kind === kind);
    if (group.length === 0) continue;
    const seed = Math.min(...group.map((r) => r.task.id));
    const lead = pickReminderTemplate(kind, seed, today);
    for (const [index, reminder] of group.entries()) {
      const line = reminderLine(reminder);
      const addition =
        index === 0 ? `${current === "" ? "" : "\n\n"}${lead}\n${line}` : `\n${line}`;
      if (current.length + addition.length <= DISCORD_MESSAGE_LIMIT) {
        current += addition;
      } else {
        // Tin mới lặp lại câu mở đầu để đọc riêng vẫn hiểu.
        messages.push(current);
        current = `${lead}\n${line}`;
      }
    }
  }
  if (current !== "") messages.push(current);
  return messages;
}
