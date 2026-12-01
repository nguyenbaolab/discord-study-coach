// Chọn việc cần nhắc. Không ghi DB: trả về danh sách việc và cờ cần cập nhật.
// Nơi gọi chỉ bật cờ SAU khi gửi tin thành công:
//   "custom"                           -> markCustomReminderSent(db, taskId, now)
//   "dueEve" | "dueMorning" | "overdue" -> markTaskReminded(db, taskId, flag)
//
// Cuối tuần không có check-in sáng, và không chuyển lời nhắc sáng sang chỗ khác:
// việc hạn thứ Bảy / Chủ nhật được nhắc trong check-in tối hôm trước (dueEve) là đủ.
// Hệ quả: việc thêm SAU check-in tối đó mà hạn rơi vào cuối tuần sẽ không có lời
// nhắc theo hạn trong ngày đến hạn (vẫn hiện trên bảng việc, giờ nhắc riêng vẫn chạy).

import type { Task, TaskReminderKind } from "../db/tasks";
import { compareByDue } from "./format";
import { DEFAULT_TIME_ZONE, addDays, isWeekend, localDateOf, zonedToUtc } from "./time";

export type ReminderKind = TaskReminderKind | "custom";

export interface Reminder {
  task: Task;
  kind: ReminderKind;
}

export interface ReminderFlag {
  taskId: number;
  flag: ReminderKind;
}

export interface ReminderPlan {
  reminders: Reminder[];
  /** Cùng thứ tự với `reminders`. */
  flags: ReminderFlag[];
}

function toPlan(reminders: Reminder[]): ReminderPlan {
  return {
    reminders,
    flags: reminders.map(({ task, kind }) => ({ taskId: task.id, flag: kind })),
  };
}

function openSortedByDue(tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => task.status === "open").sort(compareByDue);
}

/**
 * Check-in tối: việc hạn ngày mai chưa nhắc tối (dueEve), rồi việc quá hạn chưa nhắc
 * nhẹ (overdue, mỗi việc đúng một lần).
 */
export function eveningReminders(
  tasks: readonly Task[],
  now: Date,
  timeZone: string = DEFAULT_TIME_ZONE,
): ReminderPlan {
  const today = localDateOf(now, timeZone);
  const tomorrow = addDays(today, 1);
  const open = openSortedByDue(tasks);
  const dueEve = open.filter((t) => t.dueDate === tomorrow && !t.dueEveReminded);
  const overdue = open.filter((t) => t.dueDate !== null && t.dueDate < today && !t.overdueNudged);
  return toPlan([
    ...dueEve.map((task): Reminder => ({ task, kind: "dueEve" })),
    ...overdue.map((task): Reminder => ({ task, kind: "overdue" })),
  ]);
}

/** Check-in sáng: việc hạn hôm nay chưa nhắc sáng. Cuối tuần luôn rỗng (xem đầu file). */
export function morningReminders(
  tasks: readonly Task[],
  now: Date,
  timeZone: string = DEFAULT_TIME_ZONE,
): ReminderPlan {
  const today = localDateOf(now, timeZone);
  if (isWeekend(today)) return toPlan([]);
  return toPlan(
    openSortedByDue(tasks)
      .filter((task) => task.dueDate === today && !task.dueMorningReminded)
      .map((task): Reminder => ({ task, kind: "dueMorning" })),
  );
}

/** Giờ nhắc riêng đã đến và chưa gửi (chạy ở mọi lượt cron), giờ hẹn sớm trước. */
export function customReminders(tasks: readonly Task[], now: Date): ReminderPlan {
  const nowMs = now.getTime();
  return toPlan(
    tasks
      .filter(
        (task) =>
          task.status === "open" &&
          task.remindAt !== null &&
          task.remindSentAt === null &&
          Date.parse(task.remindAt) <= nowMs,
      )
      .sort((a, b) => Date.parse(a.remindAt!) - Date.parse(b.remindAt!) || a.id - b.id)
      .map((task): Reminder => ({ task, kind: "custom" })),
  );
}

type Period = "morning" | "noon" | "afternoon" | "evening" | "night";
type DayWord = "today" | "tomorrow";

// Nhận cả có dấu và không dấu, nhưng không bỏ dấu tuỳ tiện ("tôi" không phải "tối").
const PERIOD_WORDS: ReadonlyMap<string, Period> = new Map([
  ["sáng", "morning"],
  ["sang", "morning"],
  ["trưa", "noon"],
  ["trua", "noon"],
  ["chiều", "afternoon"],
  ["chieu", "afternoon"],
  ["tối", "evening"],
  ["toi", "evening"],
  ["đêm", "night"],
  ["dem", "night"],
  ["khuya", "night"],
]);

const DAY_WORDS: ReadonlyMap<string, DayWord> = new Map([
  ["nay", "today"],
  ["mai", "tomorrow"],
]);

const FILLER_WORDS = new Set(["lúc", "luc", "vào", "vao", "ngày", "ngay", "hôm", "hom"]);

// "15:00" | "15h" | "15h30" | "3 giờ 15 phút" | "3h rưỡi" | "3"
const CLOCK =
  /^(\d{1,2})(?:\s*:\s*(\d{2})|\s*(giờ|gio|h|g)(?:\s*(rưỡi|ruoi)|\s*(\d{1,2})(?:\s*(?:phút|phut|p))?)?)?$/;

// Giờ nói kèm buổi -> giờ 24h; null nếu vô lý (ví dụ "9h chiều").
function to24Hour(hour: number, period: Period): number | null {
  const between = (low: number, high: number): boolean => hour >= low && hour <= high;
  switch (period) {
    case "morning":
      return between(0, 11) ? hour : null;
    case "noon":
      if (between(10, 14)) return hour;
      return between(1, 2) ? hour + 12 : null;
    case "afternoon":
      if (between(12, 19)) return hour;
      return between(1, 7) ? hour + 12 : null;
    case "evening":
      if (hour === 12) return 0;
      if (between(17, 23)) return hour;
      return between(5, 11) ? hour + 12 : null;
    case "night":
      if (hour === 12) return 0;
      if (between(0, 4) || between(21, 23)) return hour;
      return between(9, 11) ? hour + 12 : null;
  }
}

/**
 * Đọc giờ nhắc đơn giản theo giờ local và trả UTC ISO, ví dụ "15:00", "3h chiều",
 * "lúc 8h30 sáng mai", "9 giờ tối nay". Không có buổi thì hiểu theo đồng hồ 24h
 * ("3h" là 03:00). Giờ đã qua (hoặc đúng bây giờ) thì lấy ngày mai.
 *
 * Trả null nếu không hiểu, gồm: giờ vô lý, thừa chữ lạ, nói "nay" mà giờ đã qua,
 * hoặc "đêm mai" (không rõ là đêm nào).
 */
export function parseReminderTime(
  text: string,
  now: Date,
  timeZone: string = DEFAULT_TIME_ZONE,
): string | null {
  let period: Period | undefined;
  let day: DayWord | undefined;
  const clockWords: string[] = [];
  for (const word of text.normalize("NFC").toLowerCase().split(/\s+/)) {
    const wordPeriod = PERIOD_WORDS.get(word);
    const wordDay = DAY_WORDS.get(word);
    if (wordPeriod !== undefined) {
      if (period !== undefined) return null;
      period = wordPeriod;
    } else if (wordDay !== undefined) {
      if (day !== undefined) return null;
      day = wordDay;
    } else if (word !== "" && !FILLER_WORDS.has(word)) {
      clockWords.push(word);
    }
  }

  const match = CLOCK.exec(clockWords.join(" "));
  if (match === null) return null;
  const [, hourText, colonMinute, unit, half, unitMinute] = match;
  // Số trần chỉ có nghĩa khi đi kèm buổi ("3 chiều").
  if (colonMinute === undefined && unit === undefined && period === undefined) return null;

  const spokenHour = Number(hourText);
  const hour = period === undefined ? spokenHour : to24Hour(spokenHour, period);
  const minute = half !== undefined ? 30 : Number(colonMinute ?? unitMinute ?? 0);
  if (hour === null || hour > 23 || minute > 59) return null;

  // Nửa đêm và rạng sáng nói theo "đêm": thuộc về ngày lịch sau buổi tối đang nói tới.
  const afterMidnight = (period === "night" || period === "evening") && hour < 5;
  if (afterMidnight && day === "tomorrow") return null;

  const today = localDateOf(now, timeZone);
  const date = day === "tomorrow" ? addDays(today, 1) : today;
  let at = zonedToUtc(date, hour, minute, timeZone);
  if (at.getTime() <= now.getTime()) {
    // "2h đêm nay" nói lúc ban ngày nghĩa là đêm sắp tới.
    if (day === "today" && !afterMidnight) return null;
    at = zonedToUtc(addDays(date, 1), hour, minute, timeZone);
  }
  return at.toISOString();
}
