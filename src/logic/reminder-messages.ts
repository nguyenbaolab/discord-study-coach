// Mẫu câu nhắc có sẵn, không gọi AI. Giọng nhẹ nhàng, không trách.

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
    "⏰ Đến giờ bạn hẹn rồi nè:",
    "⏰ Mình nhắc như đã hẹn nhé:",
    "⏰ Ting! Lời nhắc bạn đặt đây:",
    "⏰ Bạn nhờ mình nhắc giờ này:",
  ],
  dueMorning: [
    "☀️ Chào buổi sáng! Hôm nay là hạn của:",
    "☀️ Nhắc nhẹ đầu ngày, mấy việc đến hạn hôm nay:",
    "☀️ Sáng nay mình gửi bạn việc có hạn trong ngày:",
    "☀️ Ngày mới nhé! Đến hạn hôm nay có:",
  ],
  dueEve: [
    "🌙 Ngày mai là hạn của mấy việc này, bạn xem qua nhé:",
    "🌙 Báo trước một chút để bạn dễ sắp xếp, hạn ngày mai:",
    "🌙 Mình nhắc sớm nè, đến hạn vào ngày mai:",
    "🌙 Chuẩn bị nhẹ cho ngày mai nhé, sắp đến hạn:",
  ],
  overdue: [
    "🌱 Mấy việc này đã qua hạn một chút. Không sao đâu, khi nào tiện mình xem lại hoặc dời hạn nhé:",
    "🌱 Nhắc nhẹ một lần thôi: các việc dưới đây đã qua hạn, bạn muốn làm tiếp hay đổi hạn đều được:",
    "🌱 Có việc đã qua hạn, cứ từ từ nha. Cần chia nhỏ hay dời ngày thì nhắn mình:",
    "🌱 Gửi bạn mấy việc đã qua ngày hẹn, làm theo nhịp của bạn là được:",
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
