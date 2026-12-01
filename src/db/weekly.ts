import { assertLimit, assertLocalDate, requireRow, toUtcIso } from "./values";

export interface WeeklySummary {
  /** Ngày local đầu tuần. */
  weekStart: string;
  content: string;
  createdAt: string;
}

export type PendingQuestionStatus = "open" | "answered" | "expired";

export interface PendingQuestion {
  id: number;
  /** Loại câu hỏi, ví dụ "weekly_keep". */
  kind: string;
  /** Khoá chống hỏi trùng trong cùng loại, ví dụ weekStart. */
  refKey: string;
  channelId: string;
  messageId: string | null;
  askedAt: string;
  expiresAt: string;
  status: PendingQuestionStatus;
  answer: string | null;
  resolvedAt: string | null;
}

interface WeeklySummaryRow {
  week_start: string;
  content: string;
  created_at: string;
}

interface PendingQuestionRow {
  id: number;
  kind: string;
  ref_key: string;
  channel_id: string;
  message_id: string | null;
  asked_at: string;
  expires_at: string;
  status: PendingQuestionStatus;
  answer: string | null;
  resolved_at: string | null;
}

function toSummary(row: WeeklySummaryRow): WeeklySummary {
  return { weekStart: row.week_start, content: row.content, createdAt: row.created_at };
}

function toQuestion(row: PendingQuestionRow): PendingQuestion {
  return {
    id: row.id,
    kind: row.kind,
    refKey: row.ref_key,
    channelId: row.channel_id,
    messageId: row.message_id,
    askedAt: row.asked_at,
    expiresAt: row.expires_at,
    status: row.status,
    answer: row.answer,
    resolvedAt: row.resolved_at,
  };
}

/** Ghi tóm tắt tuần; ghi lại cùng tuần thì thay nội dung. */
export async function saveWeeklySummary(
  db: D1Database,
  weekStart: string,
  content: string,
  now: Date = new Date(),
): Promise<WeeklySummary> {
  const row = await db
    .prepare(
      `INSERT INTO weekly_summaries (week_start, content, created_at) VALUES (?, ?, ?)
       ON CONFLICT (week_start) DO UPDATE SET content = excluded.content, created_at = excluded.created_at
       RETURNING *`,
    )
    .bind(assertLocalDate(weekStart), content, now.toISOString())
    .first<WeeklySummaryRow>();
  return toSummary(requireRow(row));
}

export async function getWeeklySummary(
  db: D1Database,
  weekStart: string,
): Promise<WeeklySummary | null> {
  const row = await db
    .prepare("SELECT * FROM weekly_summaries WHERE week_start = ?")
    .bind(assertLocalDate(weekStart))
    .first<WeeklySummaryRow>();
  return row ? toSummary(row) : null;
}

/** Tuần mới nhất trước. */
export async function listWeeklySummaries(db: D1Database, limit = 4): Promise<WeeklySummary[]> {
  const { results } = await db
    .prepare("SELECT * FROM weekly_summaries ORDER BY week_start DESC LIMIT ?")
    .bind(assertLimit(limit))
    .all<WeeklySummaryRow>();
  return results.map(toSummary);
}

/** Tạo câu hỏi đang chờ. Trả null nếu (kind, refKey) đã được hỏi. */
export async function createPendingQuestion(
  db: D1Database,
  input: {
    kind: string;
    refKey: string;
    channelId: string;
    messageId?: string | null;
    expiresAt: string | Date;
  },
  now: Date = new Date(),
): Promise<PendingQuestion | null> {
  const row = await db
    .prepare(
      `INSERT INTO pending_questions (kind, ref_key, channel_id, message_id, asked_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (kind, ref_key) DO NOTHING RETURNING *`,
    )
    .bind(
      input.kind,
      input.refKey,
      input.channelId,
      input.messageId ?? null,
      now.toISOString(),
      toUtcIso(input.expiresAt),
    )
    .first<PendingQuestionRow>();
  return row ? toQuestion(row) : null;
}

/**
 * Câu hỏi đang mở mới nhất của một loại. Có thể đã quá `expiresAt` mà chưa được đóng,
 * nên nơi nhận câu trả lời cần tự so thời hạn.
 */
export async function getOpenPendingQuestion(
  db: D1Database,
  kind: string,
): Promise<PendingQuestion | null> {
  const row = await db
    .prepare(
      `SELECT * FROM pending_questions WHERE status = 'open' AND kind = ?
       ORDER BY asked_at DESC, id DESC LIMIT 1`,
    )
    .bind(kind)
    .first<PendingQuestionRow>();
  return row ? toQuestion(row) : null;
}

/**
 * Câu hỏi mới nhất của một loại, ở bất kỳ trạng thái nào. Cron dùng để làm nốt việc
 * sau khi câu hỏi đã đóng mà bước xử lý bị lỗi giữa chừng.
 */
export async function getLatestPendingQuestion(
  db: D1Database,
  kind: string,
): Promise<PendingQuestion | null> {
  const row = await db
    .prepare(
      "SELECT * FROM pending_questions WHERE kind = ? ORDER BY asked_at DESC, id DESC LIMIT 1",
    )
    .bind(kind)
    .first<PendingQuestionRow>();
  return row ? toQuestion(row) : null;
}

/** Câu hỏi còn mở nhưng đã hết hạn chờ. */
export async function listExpiredPendingQuestions(
  db: D1Database,
  now: Date = new Date(),
): Promise<PendingQuestion[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM pending_questions WHERE status = 'open' AND expires_at <= ?
       ORDER BY expires_at, id`,
    )
    .bind(now.toISOString())
    .all<PendingQuestionRow>();
  return results.map(toQuestion);
}

/** Đóng câu hỏi. False nếu đã đóng trước đó (chỉ một bên được xử lý). */
export async function resolvePendingQuestion(
  db: D1Database,
  id: number,
  resolution: { status: "answered" | "expired"; answer?: string | null },
  now: Date = new Date(),
): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE pending_questions SET status = ?, answer = ?, resolved_at = ?
       WHERE id = ? AND status = 'open' RETURNING id`,
    )
    .bind(resolution.status, resolution.answer ?? null, now.toISOString(), id)
    .first();
  return row !== null;
}
