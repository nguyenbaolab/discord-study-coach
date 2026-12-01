import { assertLocalDate, requireRow } from "./values";

export type CheckinKind = "morning" | "evening" | "free";

export interface Checkin {
  id: number;
  localDate: string;
  kind: CheckinKind;
  content: string;
  authorId: string;
  createdAt: string;
}

export type NewCheckin = Pick<Checkin, "localDate" | "kind" | "content" | "authorId">;

interface CheckinRow {
  id: number;
  local_date: string;
  kind: CheckinKind;
  content: string;
  author_id: string;
  created_at: string;
}

function toCheckin(row: CheckinRow): Checkin {
  return {
    id: row.id,
    localDate: row.local_date,
    kind: row.kind,
    content: row.content,
    authorId: row.author_id,
    createdAt: row.created_at,
  };
}

export async function addCheckin(
  db: D1Database,
  input: NewCheckin,
  now: Date = new Date(),
): Promise<Checkin> {
  const row = await db
    .prepare(
      `INSERT INTO checkins (local_date, kind, content, author_id, created_at)
       VALUES (?, ?, ?, ?, ?) RETURNING *`,
    )
    .bind(
      assertLocalDate(input.localDate),
      input.kind,
      input.content,
      input.authorId,
      now.toISOString(),
    )
    .first<CheckinRow>();
  return toCheckin(requireRow(row));
}

/** Check-in trong khoảng ngày local [from, to], cũ nhất trước. */
export async function listCheckins(
  db: D1Database,
  from: string,
  to: string,
  filter: { authorId?: string; kind?: CheckinKind } = {},
): Promise<Checkin[]> {
  const where = ["local_date BETWEEN ? AND ?"];
  const values = [assertLocalDate(from), assertLocalDate(to)];
  if (filter.authorId !== undefined) {
    where.push("author_id = ?");
    values.push(filter.authorId);
  }
  if (filter.kind !== undefined) {
    where.push("kind = ?");
    values.push(filter.kind);
  }
  const { results } = await db
    .prepare(`SELECT * FROM checkins WHERE ${where.join(" AND ")} ORDER BY local_date, created_at, id`)
    .bind(...values)
    .all<CheckinRow>();
  return results.map(toCheckin);
}
