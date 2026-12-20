// Dựng phần ngữ cảnh đưa vào prompt: việc chưa xong, check-in 14 ngày, trạng thái
// hiện hành, 20 tin gần nhất; không vượt ngân sách ký tự.

import type { Checkin, CheckinKind } from "../db/checkins";
import type { StoredMessage } from "../db/messages";
import type { StateDoc } from "../db/state-doc";
import type { Task } from "../db/tasks";
import { compareByDue, effortParts, oneLine, truncate, weekdayName } from "./format";
import { DEFAULT_TIME_ZONE, addDays, toLocalDateTime } from "./time";

export const DEFAULT_CONTEXT_BUDGET = 12_000;
export const CONTEXT_CHECKIN_DAYS = 14;
export const CONTEXT_MESSAGE_LIMIT = 20;

const MAX_TITLE = 160;
const MAX_NOTES = 120;
const MAX_CHECKIN = 400;
const MAX_MESSAGE = 400;

export interface ContextInput {
  now: Date;
  /** Việc đã xong nếu lẫn vào sẽ bị bỏ. */
  tasks: readonly Task[];
  /** Có thể rộng hơn 14 ngày, hàm tự lọc. */
  checkins: readonly Checkin[];
  stateDoc: StateDoc | null;
  /** Có thể nhiều hơn 20, hàm tự lấy 20 tin mới nhất. */
  messages: readonly StoredMessage[];
  /** Để ghi nhãn người được coach và người khác. */
  coacheeUserId?: string;
  /** Lần reset gần nhất. Trong 14 ngày thì ghi chú cho model biết việc cũ không còn hiệu lực. */
  lastReset?: { at: string; count: number } | null;
  /** Độ dài tối đa của kết quả (ký tự). */
  budgetChars?: number;
  timeZone?: string;
}

function addDaysIso(at: Date, days: number): string {
  return new Date(at.getTime() + days * 24 * 60 * 60_000).toISOString();
}

const CHECKIN_LABELS: Record<CheckinKind, string> = {
  morning: "sáng",
  evening: "tối",
  free: "tự do",
};

interface Section {
  title: string;
  /** Theo thứ tự hiển thị. */
  lines: string[];
  /** Khi thiếu chỗ giữ phần đầu hay phần cuối danh sách. */
  keep: "first" | "last";
  /** Tỉ lệ ngân sách được đảm bảo. */
  weight: number;
}

const fullText = (section: Section): string => [section.title, ...section.lines].join("\n");

// Chia ngân sách: phần nào cần ít hơn suất của mình thì phần dư chia cho phần còn lại.
function allocate(sections: Section[], budget: number): Map<Section, number> {
  const result = new Map<Section, number>();
  let pending = [...sections];
  let remaining = budget;
  while (pending.length > 0) {
    const totalWeight = pending.reduce((sum, s) => sum + s.weight, 0);
    const share = (s: Section): number => Math.floor((remaining * s.weight) / totalWeight);
    const small = pending.find((s) => fullText(s).length <= share(s));
    if (small === undefined) {
      for (const s of pending) result.set(s, share(s));
      break;
    }
    const used = fullText(small).length;
    result.set(small, used);
    remaining -= used;
    pending = pending.filter((s) => s !== small);
  }
  return result;
}

function fitSection(section: Section, limit: number): string {
  const full = fullText(section);
  if (full.length <= limit) return full;
  const total = section.lines.length;
  for (let count = total - 1; count >= 1; count--) {
    const note = `(lược bớt ${total - count} dòng)`;
    const kept =
      section.keep === "first"
        ? [...section.lines.slice(0, count), note]
        : [note, ...section.lines.slice(total - count)];
    const text = [section.title, ...kept].join("\n");
    if (text.length <= limit) return text;
  }
  // Một dòng cũng không vừa: cắt ngắn dòng quan trọng nhất.
  const line = section.lines[section.keep === "first" ? 0 : total - 1] ?? "";
  return truncate(`${section.title}\n${line}`, limit);
}

function taskLine(task: Task, today: string): string {
  const parts: string[] = [];
  if (task.dueDate !== null) {
    const when =
      task.dueDate < today ? ", đã qua hạn" : task.dueDate === today ? ", hôm nay" : "";
    parts.push(`hạn ${task.dueDate}${when}`);
  }
  parts.push(...effortParts(task));
  const details = parts.length > 0 ? ` (${parts.join(" · ")})` : "";
  const notes = task.notes ? ` — ghi chú: ${truncate(oneLine(task.notes), MAX_NOTES)}` : "";
  return `- #${task.id} ${truncate(oneLine(task.title), MAX_TITLE)}${details}${notes}`;
}

function compareMessages(a: StoredMessage, b: StoredMessage): number {
  // Cùng mốc thời gian thì so snowflake như số: dài hơn là lớn hơn.
  return (
    a.createdAt.localeCompare(b.createdAt) ||
    a.id.length - b.id.length ||
    a.id.localeCompare(b.id)
  );
}

export function buildContext(input: ContextInput): string {
  const timeZone = input.timeZone ?? DEFAULT_TIME_ZONE;
  const budget = input.budgetChars ?? DEFAULT_CONTEXT_BUDGET;
  const now = toLocalDateTime(input.now, timeZone);
  const clock = (hour: number, minute: number): string =>
    `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  const header = `Bây giờ: ${weekdayName(now.date)} ${now.date} ${clock(now.hour, now.minute)} (múi giờ ${timeZone})`;

  const isOther = (authorId: string): boolean =>
    input.coacheeUserId !== undefined && authorId !== input.coacheeUserId;

  const state = input.stateDoc?.content.trim() ?? "";
  const stateSection: Section = {
    title: "## Trạng thái hiện tại",
    // Hạ cấp tiêu đề bên trong để không lẫn với các mục của ngữ cảnh.
    lines:
      state === ""
        ? ["(chưa có)"]
        : state.split("\n").map((line) => line.replace(/^#{1,2}(?=\s)/, "###")),
    keep: "first",
    weight: 25,
  };

  const taskLines = input.tasks
    .filter((task) => task.status === "open")
    .sort(compareByDue)
    .map((task) => taskLine(task, now.date));
  const taskSection: Section = {
    title: "## Việc chưa xong",
    lines: taskLines.length > 0 ? taskLines : ["(không có)"],
    keep: "first",
    weight: 35,
  };

  const from = addDays(now.date, 1 - CONTEXT_CHECKIN_DAYS);
  const checkinLines = input.checkins
    .filter((c) => c.localDate >= from && c.localDate <= now.date)
    .sort(
      (a, b) =>
        a.localDate.localeCompare(b.localDate) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id - b.id,
    )
    .map((c) => {
      const other = isOther(c.authorId) ? " (người khác)" : "";
      return `- ${c.localDate} ${CHECKIN_LABELS[c.kind]}${other}: ${truncate(oneLine(c.content), MAX_CHECKIN)}`;
    });
  const checkinSection: Section = {
    title: `## Check-in ${CONTEXT_CHECKIN_DAYS} ngày gần đây`,
    lines: checkinLines.length > 0 ? checkinLines : ["(chưa có)"],
    keep: "last",
    weight: 15,
  };

  // Nội dung tin nhắn được gộp một dòng để không giả được tiêu đề mục.
  const messageLines = [...input.messages]
    .sort(compareMessages)
    .slice(-CONTEXT_MESSAGE_LIMIT)
    .map((m) => {
      const at = toLocalDateTime(new Date(m.createdAt), timeZone);
      const who = m.isBot ? "Bot" : isOther(m.authorId) ? "Người khác" : "Người học";
      const stamp = `${at.date.slice(8, 10)}/${at.date.slice(5, 7)} ${clock(at.hour, at.minute)}`;
      return `- [${stamp}] ${who}: ${truncate(oneLine(m.content), MAX_MESSAGE)}`;
    });
  const messageSection: Section = {
    title: "## Tin nhắn gần đây",
    lines: messageLines.length > 0 ? messageLines : ["(chưa có)"],
    keep: "last",
    weight: 25,
  };

  const sections = [stateSection, taskSection, checkinSection, messageSection];
  const reset = input.lastReset;
  const resetIsRecent =
    reset !== null &&
    reset !== undefined &&
    reset.at <= input.now.toISOString() &&
    reset.at >= addDaysIso(input.now, -CONTEXT_CHECKIN_DAYS);
  if (reset && resetIsRecent) {
    const at = toLocalDateTime(new Date(reset.at), timeZone);
    sections.splice(1, 0, {
      title: "## Đã reset",
      lines: [
        `- ${at.date} ${clock(at.hour, at.minute)}: cô ấy reset, ${reset.count} việc cũ bị xoá sổ.`,
        '- Việc, hạn và kế hoạch cũ trong trạng thái, check-in và tin nhắn trước mốc này không còn hiệu lực. Không nhắc lại, không gợi ý chúng. Chỉ làm theo mục "Việc chưa xong".',
      ],
      keep: "first",
      weight: 10,
    });
  }
  const separators = 2 * sections.length;
  const limits = allocate(sections, Math.max(0, budget - header.length - separators));
  const text = [header, ...sections.map((s) => fitSection(s, limits.get(s) ?? 0))]
    .filter((block) => block !== "")
    .join("\n\n");
  // Chốt chặn cho ngân sách quá nhỏ.
  return truncate(text, budget);
}
