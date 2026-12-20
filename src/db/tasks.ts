import { foldVietnamese, withoutDonePrefix, words } from "./text";
import { assertLimit, assertLocalDate, requireRow, toUtcIso } from "./values";

/** `reset`: open work she wiped with a reset. Kept for history, never shown or counted. */
export type TaskStatus = "open" | "done" | "expired" | "reset";
/** 1 = dễ, 3 = khó. */
export type TaskComplexity = 1 | 2 | 3;
export type TaskReminderKind = "dueEve" | "dueMorning" | "overdue";

export interface Task {
  id: number;
  title: string;
  notes: string | null;
  /** Ngày local YYYY-MM-DD. */
  dueDate: string | null;
  estimateMinutes: number | null;
  complexity: TaskComplexity | null;
  status: TaskStatus;
  createdAt: string;
  doneAt: string | null;
  /** Ngày local lúc hoàn thành. */
  doneDate: string | null;
  /** Giờ nhắc riêng, UTC ISO. */
  remindAt: string | null;
  remindSentAt: string | null;
  dueEveReminded: boolean;
  dueMorningReminded: boolean;
  overdueNudged: boolean;
  /** UTC ISO moment of the reset; set only when status is "reset". */
  resetAt: string | null;
}

export interface TaskEffort {
  /** Số nguyên phút > 0; null để xoá. */
  estimateMinutes?: number | null;
  complexity?: TaskComplexity | null;
}

export interface NewTask extends TaskEffort {
  title: string;
  notes?: string | null;
  dueDate?: string | null;
  remindAt?: string | Date | null;
}

/** Trường không truyền (undefined) giữ nguyên; null để xoá. */
export type TaskPatch = Partial<NewTask>;

export interface TaskMatch {
  task: Task;
  /** 0–100; 100 là khớp id hoặc khớp nguyên tiêu đề, dưới 60 là chỉ khớp một phần. */
  score: number;
}

interface TaskRow {
  id: number;
  title: string;
  notes: string | null;
  due_date: string | null;
  estimate_minutes: number | null;
  complexity: TaskComplexity | null;
  status: TaskStatus;
  created_at: string;
  done_at: string | null;
  done_date: string | null;
  remind_at: string | null;
  remind_sent_at: string | null;
  due_eve_reminded: number;
  due_morning_reminded: number;
  overdue_nudged: number;
  reset_at: string | null;
}

const REMINDER_COLUMNS: Record<TaskReminderKind, string> = {
  dueEve: "due_eve_reminded",
  dueMorning: "due_morning_reminded",
  overdue: "overdue_nudged",
};

// Có hạn trước (sớm nhất lên đầu), việc không hạn xếp cuối.
const BY_DUE = "ORDER BY due_date IS NULL, due_date, id";

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    dueDate: row.due_date,
    estimateMinutes: row.estimate_minutes,
    complexity: row.complexity,
    status: row.status,
    createdAt: row.created_at,
    doneAt: row.done_at,
    doneDate: row.done_date,
    remindAt: row.remind_at,
    remindSentAt: row.remind_sent_at,
    dueEveReminded: row.due_eve_reminded === 1,
    dueMorningReminded: row.due_morning_reminded === 1,
    overdueNudged: row.overdue_nudged === 1,
    resetAt: row.reset_at,
  };
}

function cleanTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed === "") {
    throw new RangeError("Task title must not be empty");
  }
  return trimmed;
}

function cleanDueDate(dueDate: string | null): string | null {
  return dueDate === null ? null : assertLocalDate(dueDate);
}

function cleanRemindAt(remindAt: string | Date | null): string | null {
  return remindAt === null ? null : toUtcIso(remindAt);
}

function cleanEstimate(minutes: number | null): number | null {
  if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1)) {
    throw new RangeError(`estimateMinutes must be a positive integer: ${minutes}`);
  }
  return minutes;
}

function cleanComplexity(complexity: number | null): number | null {
  if (complexity !== null && complexity !== 1 && complexity !== 2 && complexity !== 3) {
    throw new RangeError(`complexity must be 1, 2 or 3: ${complexity}`);
  }
  return complexity;
}

export async function createTask(
  db: D1Database,
  input: NewTask,
  now: Date = new Date(),
): Promise<Task> {
  const row = await db
    .prepare(
      `INSERT INTO tasks (title, notes, due_date, estimate_minutes, complexity, remind_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    )
    .bind(
      cleanTitle(input.title),
      input.notes ?? null,
      cleanDueDate(input.dueDate ?? null),
      cleanEstimate(input.estimateMinutes ?? null),
      cleanComplexity(input.complexity ?? null),
      cleanRemindAt(input.remindAt ?? null),
      now.toISOString(),
    )
    .first<TaskRow>();
  return toTask(requireRow(row));
}

export async function getTask(db: D1Database, id: number): Promise<Task | null> {
  const row = await db.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first<TaskRow>();
  return row ? toTask(row) : null;
}

/**
 * Sửa việc. Đổi hạn sang giá trị khác thì xoá 3 cờ đã nhắc;
 * đổi giờ nhắc riêng sang giá trị khác thì xoá remindSentAt.
 * Trả null nếu không có id.
 */
export async function updateTask(
  db: D1Database,
  id: number,
  patch: TaskPatch,
): Promise<Task | null> {
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  const set = (clause: string, value: string | number | null): void => {
    sets.push(clause);
    values.push(value);
  };

  if (patch.title !== undefined) set("title = ?", cleanTitle(patch.title));
  if (patch.notes !== undefined) set("notes = ?", patch.notes);
  if (patch.estimateMinutes !== undefined) {
    set("estimate_minutes = ?", cleanEstimate(patch.estimateMinutes));
  }
  if (patch.complexity !== undefined) set("complexity = ?", cleanComplexity(patch.complexity));
  // Trong UPDATE của SQLite, vế phải đọc giá trị cũ của dòng, nên CASE so được cũ với mới.
  if (patch.dueDate !== undefined) {
    const dueDate = cleanDueDate(patch.dueDate);
    set("due_date = ?", dueDate);
    for (const column of Object.values(REMINDER_COLUMNS)) {
      set(`${column} = CASE WHEN due_date IS ? THEN ${column} ELSE 0 END`, dueDate);
    }
  }
  if (patch.remindAt !== undefined) {
    const remindAt = cleanRemindAt(patch.remindAt);
    set("remind_at = ?", remindAt);
    set("remind_sent_at = CASE WHEN remind_at IS ? THEN remind_sent_at ELSE NULL END", remindAt);
  }

  if (sets.length === 0) return getTask(db, id);

  const row = await db
    .prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ? RETURNING *`)
    .bind(...values, id)
    .first<TaskRow>();
  return row ? toTask(row) : null;
}

/** Chỉ sửa thời gian ước tính và/hoặc độ phức tạp. Trả null nếu không có id. */
export async function setTaskEffort(
  db: D1Database,
  id: number,
  effort: TaskEffort,
): Promise<Task | null> {
  return updateTask(db, id, {
    estimateMinutes: effort.estimateMinutes,
    complexity: effort.complexity,
  });
}

/** Close an open task without a done date, so it does not count as finished work. */
export async function expireTask(db: D1Database, id: number): Promise<boolean> {
  const row = await db
    .prepare(`UPDATE tasks SET status = 'expired' WHERE id = ? AND status = 'open' RETURNING id`)
    .bind(id)
    .first();
  return row !== null;
}

/**
 * Set every open task aside: status becomes "reset" with the reset time. Nothing is deleted.
 * Done and expired rows are untouched. Any reminder on a reset row stops being sent,
 * because reminders only read open rows. Returns the rows that were reset, oldest id first.
 */
export async function resetOpenTasks(db: D1Database, now: Date = new Date()): Promise<Task[]> {
  const { results } = await db
    .prepare(
      `UPDATE tasks SET status = 'reset', reset_at = ? WHERE status = 'open' RETURNING *`,
    )
    .bind(now.toISOString())
    .all<TaskRow>();
  return results.map(toTask).sort((a, b) => a.id - b.id);
}

/** Đánh dấu xong. Trả null nếu không có id hoặc việc đã xong từ trước. */
export async function completeTask(
  db: D1Database,
  id: number,
  input: { doneDate: string; now?: Date },
): Promise<Task | null> {
  const row = await db
    .prepare(
      `UPDATE tasks SET status = 'done', done_at = ?, done_date = ?
       WHERE id = ? AND status IN ('open', 'expired') RETURNING *`,
    )
    .bind((input.now ?? new Date()).toISOString(), assertLocalDate(input.doneDate), id)
    .first<TaskRow>();
  return row ? toTask(row) : null;
}

/** Every task due on a local date, any status. */
export async function listTasksDueOn(db: D1Database, dueDate: string): Promise<Task[]> {
  const { results } = await db
    .prepare(`SELECT * FROM tasks WHERE due_date = ? ORDER BY id`)
    .bind(assertLocalDate(dueDate))
    .all<TaskRow>();
  return results.map(toTask);
}

/**
 * Việc chưa xong, sắp theo hạn.
 * `dueOn`: đúng ngày đó. `dueBefore`: hạn trước ngày đó (dùng hôm nay để lấy việc quá hạn).
 */
export async function listOpenTasks(
  db: D1Database,
  filter: { dueOn?: string; dueBefore?: string } = {},
): Promise<Task[]> {
  const where = ["status = 'open'"];
  const values: string[] = [];
  if (filter.dueOn !== undefined) {
    where.push("due_date = ?");
    values.push(assertLocalDate(filter.dueOn));
  }
  if (filter.dueBefore !== undefined) {
    where.push("due_date < ?");
    values.push(assertLocalDate(filter.dueBefore));
  }
  const { results } = await db
    .prepare(`SELECT * FROM tasks WHERE ${where.join(" AND ")} ${BY_DUE}`)
    .bind(...values)
    .all<TaskRow>();
  return results.map(toTask);
}

/** Việc đã xong trong khoảng ngày local [from, to], cũ nhất trước. */
export async function listTasksDoneBetween(
  db: D1Database,
  from: string,
  to: string,
): Promise<Task[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM tasks WHERE status = 'done' AND done_date BETWEEN ? AND ?
       ORDER BY done_at, id`,
    )
    .bind(assertLocalDate(from), assertLocalDate(to))
    .all<TaskRow>();
  return results.map(toTask);
}

/** Standing tasks closed without being finished, oldest first. */
export async function listExpiredTasksBetween(
  db: D1Database,
  from: string,
  to: string,
): Promise<Task[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM tasks WHERE status = 'expired' AND due_date BETWEEN ? AND ?
       ORDER BY due_date, id`,
    )
    .bind(assertLocalDate(from), assertLocalDate(to))
    .all<TaskRow>();
  return results.map(toTask);
}

/** Việc chưa xong có giờ nhắc riêng đã đến và chưa gửi. */
export async function listDueCustomReminders(
  db: D1Database,
  now: Date = new Date(),
): Promise<Task[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM tasks
       WHERE status = 'open' AND remind_at IS NOT NULL AND remind_sent_at IS NULL AND remind_at <= ?
       ORDER BY remind_at, id`,
    )
    .bind(now.toISOString())
    .all<TaskRow>();
  return results.map(toTask);
}

/** Ghi nhận đã gửi giờ nhắc riêng. Trả false nếu đã ghi trước đó hoặc không có giờ nhắc. */
export async function markCustomReminderSent(
  db: D1Database,
  id: number,
  now: Date = new Date(),
): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE tasks SET remind_sent_at = ?
       WHERE id = ? AND remind_at IS NOT NULL AND remind_sent_at IS NULL RETURNING id`,
    )
    .bind(now.toISOString(), id)
    .first();
  return row !== null;
}

/** Bật cờ đã nhắc theo hạn. Trả false nếu cờ đã bật hoặc không có id. */
export async function markTaskReminded(
  db: D1Database,
  id: number,
  kind: TaskReminderKind,
): Promise<boolean> {
  const column = REMINDER_COLUMNS[kind];
  const row = await db
    .prepare(`UPDATE tasks SET ${column} = 1 WHERE id = ? AND ${column} = 0 RETURNING id`)
    .bind(id)
    .first();
  return row !== null;
}

// `query` và `title` đã ở dạng NFC chữ thường.
function scoreTitle(query: string, title: string): number {
  if (title === query) return 100;
  const foldedQuery = foldVietnamese(query);
  const foldedTitle = foldVietnamese(title);
  if (foldedTitle === foldedQuery) return 90;
  const queryWords = words(foldedQuery);
  // Chỉ có ký hiệu thì không tính là tìm, tránh khớp lung tung.
  if (queryWords.length === 0) return 0;
  if (title.includes(query)) return 80;
  if (foldedTitle.includes(foldedQuery)) return 70;
  const titleWords = words(foldedTitle);
  if (queryWords.every((q) => titleWords.some((t) => t.startsWith(q)))) return 60;
  const hits = queryWords.filter((q) => titleWords.includes(q)).length;
  const ratio = hits / queryWords.length;
  return ratio >= 0.5 ? Math.round(ratio * 50) : 0;
}

/**
 * Tìm việc theo id ("12", "#12") hoặc tiêu đề gần đúng (không phân biệt hoa thường, dấu).
 * Khớp nhất đứng đầu. Mặc định chỉ tìm việc chưa xong; việc đã xong chỉ xét 500 việc mới nhất.
 */
export async function findTasks(
  db: D1Database,
  query: string | number,
  options: { includeDone?: boolean; limit?: number; preferDueDate?: string } = {},
): Promise<TaskMatch[]> {
  const limit = assertLimit(options.limit ?? 5);
  const text = withoutDonePrefix(String(query).trim()).normalize("NFC").toLowerCase();
  if (text === "") return [];

  const idMatch = /^#?(\d+)$/.exec(text);
  if (idMatch) {
    const task = await getTask(db, Number(idMatch[1]));
    if (task && task.status !== "reset" && (options.includeDone || task.status !== "done")) {
      return [{ task, score: 100 }];
    }
    // "#12" chỉ có nghĩa là id; số trần thì thử tiếp như tiêu đề.
    if (text.startsWith("#")) return [];
  }

  const candidates = await listOpenTasks(db);
  if (options.includeDone) {
    const { results } = await db
      .prepare("SELECT * FROM tasks WHERE status = 'done' ORDER BY id DESC LIMIT 500")
      .all<TaskRow>();
    candidates.push(...results.map(toTask));
  }

  // sort ổn định: cùng điểm thì giữ thứ tự việc chưa xong theo hạn rồi mới tới việc đã xong.
  const prefer = options.preferDueDate;
  return candidates
    .map((task) => ({ task, score: scoreTitle(text, task.title.normalize("NFC").toLowerCase()) }))
    .filter((match) => match.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (prefer === undefined || a.task.dueDate === b.task.dueDate) return 0;
      if (a.task.dueDate === prefer) return -1;
      if (b.task.dueDate === prefer) return 1;
      return 0;
    })
    .slice(0, limit);
}
