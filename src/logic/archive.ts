// Dọn ngữ cảnh sau tóm tắt tuần. Không xoá gì: "lưu trữ" là chép sang bảng archive
// để tìm lại bằng từ khoá. Các bảng gốc giữ nguyên.

import type { Checkin, CheckinKind } from "../db/checkins";
import type { StateDoc } from "../db/state-doc";
import type { Task } from "../db/tasks";
import { replaceDStroke, words } from "../db/text";
import { CONTEXT_CHECKIN_DAYS } from "./context";
import { compareByDue, effortParts, oneLine, truncate } from "./format";
import { DEFAULT_TIME_ZONE, addDays, localDateOf } from "./time";

/**
 * Đã lưu trữ đến đâu, để chạy hằng tuần không chép trùng.
 * Nơi gọi lưu lại (ví dụ settings, dạng JSON) SAU khi `addToArchive` mọi mục.
 */
export interface ArchiveCursor {
  /** Đã lưu check-in đến hết ngày local này. */
  checkinsThrough: string | null;
  /** Đã lưu việc xong đến hết mốc UTC ISO này. */
  tasksDoneThrough: string | null;
  /** Version state_doc mới nhất đã lưu. */
  stateVersion: number | null;
}

export const EMPTY_ARCHIVE_CURSOR: ArchiveCursor = {
  checkinsThrough: null,
  tasksDoneThrough: null,
  stateVersion: null,
};

/** Khớp tham số của `addToArchive`. */
export interface ArchiveDraft {
  content: string;
  tags: string[];
}

export interface WeeklyArchiveInput {
  now: Date;
  /** Gồm cả check-in cũ chưa lưu trữ. */
  checkins: readonly Checkin[];
  /** Việc mở và việc đã xong, trộn được. */
  tasks: readonly Task[];
  /** Bản trạng thái sắp được thay. */
  oldState: StateDoc | null;
  cursor?: ArchiveCursor;
  timeZone?: string;
}

export interface WeeklyArchivePlan {
  /** Những gì còn trong ngữ cảnh cho trạng thái mới. */
  keep: { openTasks: Task[]; recentCheckins: Checkin[] };
  archive: ArchiveDraft[];
  cursor: ArchiveCursor;
}

const CHECKIN_TAGS: Record<CheckinKind, string> = {
  morning: "sáng",
  evening: "tối",
  free: "tự-do",
};

const later = <T extends string | number>(a: T | null, b: T): T => (a !== null && a > b ? a : b);

export function planWeeklyArchive(input: WeeklyArchiveInput): WeeklyArchivePlan {
  const timeZone = input.timeZone ?? DEFAULT_TIME_ZONE;
  const cursor = input.cursor ?? EMPTY_ARCHIVE_CURSOR;
  const today = localDateOf(input.now, timeZone);
  const oldestKept = addDays(today, 1 - CONTEXT_CHECKIN_DAYS);
  const lastExpired = addDays(oldestKept, -1);
  const nowIso = input.now.toISOString();

  const recentCheckins = input.checkins.filter((c) => c.localDate >= oldestKept);
  const expired = input.checkins
    .filter(
      (c) =>
        c.localDate < oldestKept &&
        (cursor.checkinsThrough === null || c.localDate > cursor.checkinsThrough),
    )
    .sort((a, b) => a.localDate.localeCompare(b.localDate) || a.id - b.id);

  const done = input.tasks
    .filter(
      (t) =>
        t.status === "done" &&
        t.doneAt !== null &&
        t.doneAt <= nowIso &&
        (cursor.tasksDoneThrough === null || t.doneAt > cursor.tasksDoneThrough),
    )
    .sort((a, b) => a.doneAt!.localeCompare(b.doneAt!) || a.id - b.id);

  const archive: ArchiveDraft[] = [
    ...expired.map((c) => ({
      content: `Check-in ${c.localDate} (${CHECKIN_TAGS[c.kind]}): ${c.content}`,
      tags: ["check-in", c.localDate],
    })),
    ...done.map((t) => {
      const doneOn = t.doneDate ?? localDateOf(new Date(t.doneAt!), timeZone);
      const due = t.dueDate === null ? "" : `, hạn ${t.dueDate}`;
      const notes = t.notes ? `\n${t.notes}` : "";
      return {
        content: `Việc đã xong #${t.id}: ${t.title} (xong ${doneOn}${due})${notes}`,
        tags: ["việc-xong", doneOn],
      };
    }),
  ];

  let stateVersion = cursor.stateVersion;
  const old = input.oldState;
  if (old !== null && (stateVersion === null || old.version > stateVersion)) {
    const savedOn = localDateOf(new Date(old.createdAt), timeZone);
    archive.push({
      content: `Trạng thái phiên bản ${old.version} (ghi ${savedOn}):\n${old.content}`,
      tags: ["trạng-thái", savedOn],
    });
    stateVersion = old.version;
  }

  return {
    keep: {
      openTasks: input.tasks.filter((t) => t.status === "open").sort(compareByDue),
      recentCheckins,
    },
    archive,
    cursor: {
      checkinsThrough: later(cursor.checkinsThrough, lastExpired),
      tasksDoneThrough: later(cursor.tasksDoneThrough, nowIso),
      stateVersion,
    },
  };
}

export const FALLBACK_STATE_MAX_CHARS = 2000;

const POINTS_HEADING = "## Ý chính";
const TASKS_HEADING = "## Việc chưa xong lúc chốt tuần";
const OMITTED_NOTE = "(đã lược bớt)";

// Lấy phần "ý chính" của trạng thái cũ: bỏ mục việc chưa xong (sẽ dựng lại từ dữ liệu mới)
// và tiêu đề "Ý chính" (sẽ thêm lại), để chạy nhiều tuần không bị chồng lên nhau.
function mainPoints(content: string): string[] {
  const lines: string[] = [];
  let skipLevel: number | null = null;
  for (const raw of content.normalize("NFC").split("\n")) {
    const line = raw.trimEnd();
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      if (skipLevel !== null && level > skipLevel) continue;
      skipLevel = null;
      const name = heading[2]!.replace(/[\s:]+$/, "").toLowerCase();
      if (name.startsWith("việc chưa xong")) {
        skipLevel = level;
        continue;
      }
      if (name === "ý chính") continue;
    } else if (skipLevel !== null) {
      continue;
    }
    if (line === "" && (lines.length === 0 || lines[lines.length - 1] === "")) continue;
    lines.push(line);
  }
  while (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

// Giữ nguyên dòng từ trên xuống cho đến hết chỗ.
function fitLines(lines: string[], limit: number, note: (omitted: number) => string): string {
  const full = lines.join("\n");
  if (full.length <= limit) return full;
  for (let count = lines.length - 1; count >= 1; count--) {
    const text = [...lines.slice(0, count), note(lines.length - count)].join("\n");
    if (text.length <= limit) return text;
  }
  return truncate(lines[0] ?? "", limit);
}

/**
 * Trạng thái mới khi không ai trả lời "tuần sau giữ lại gì?": giữ ý chính của bản cũ
 * và danh sách việc chưa xong hiện tại. Không gọi AI.
 */
export function fallbackState(
  oldState: StateDoc | string | null,
  openTasks: readonly Task[],
  options: { maxChars?: number } = {},
): string {
  const maxChars = options.maxChars ?? FALLBACK_STATE_MAX_CHARS;
  const content = typeof oldState === "string" ? oldState : (oldState?.content ?? "");
  const points = mainPoints(content);

  const taskLines = openTasks
    .filter((t) => t.status === "open")
    .sort(compareByDue)
    .map((t) => {
      const due = t.dueDate === null ? [] : [`hạn ${t.dueDate}`];
      const parts = [...due, ...effortParts(t)];
      const details = parts.length > 0 ? ` (${parts.join(" · ")})` : "";
      return `- #${t.id} ${truncate(oneLine(t.title), 120)}${details}`;
    });
  if (taskLines.length === 0) taskLines.push("(không có)");

  // Mỗi mục được ít nhất một nửa nếu cần; phần dư của mục ngắn nhường cho mục kia.
  const overhead = (points.length > 0 ? POINTS_HEADING.length + 3 : 0) + TASKS_HEADING.length + 1;
  const room = Math.max(0, maxChars - overhead);
  const tasksNeed = taskLines.join("\n").length;
  const pointsRoom = Math.max(Math.floor(room / 2), room - tasksNeed);
  const pointsText =
    points.length > 0 ? fitLines(points, pointsRoom, () => OMITTED_NOTE) : "";
  const tasksText = fitLines(
    taskLines,
    room - pointsText.length,
    (omitted) => `(còn ${omitted} việc nữa trên bảng việc)`,
  );

  const blocks = [
    pointsText === "" ? "" : `${POINTS_HEADING}\n${pointsText}`,
    `${TASKS_HEADING}\n${tasksText}`,
  ];
  return truncate(blocks.filter((b) => b !== "").join("\n\n"), maxChars);
}

export const MAX_KEYWORDS = 16;

/** Tách từ khoá an toàn cho FTS5: chỉ chữ và số, đ -> d, chữ thường, không trùng. */
export function extractKeywords(text: string): string[] {
  const found = words(replaceDStroke(text.normalize("NFC")).toLowerCase())
    // Bỏ "từ" chỉ gồm dấu rời, FTS5 coi là rỗng.
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
  return [...new Set(found)].slice(0, MAX_KEYWORDS);
}

/**
 * Biểu thức MATCH an toàn: mỗi từ bọc ngoặc kép nên AND, OR, NOT, NEAR, *, :, ^, ngoặc
 * trong input đều chỉ là chữ thường hoặc bị bỏ. null nếu không có từ nào.
 *
 * Chỉ dùng khi tự chạy MATCH. `searchArchive` của lớp db đã tự làm việc này,
 * đưa nó câu gốc, không đưa kết quả hàm này.
 */
export function toFtsQuery(text: string, mode: "all" | "any" = "all"): string | null {
  const terms = extractKeywords(text).map((word) => `"${word}"`);
  return terms.length === 0 ? null : terms.join(mode === "all" ? " " : " OR ");
}
