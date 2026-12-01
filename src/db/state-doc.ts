import { assertLimit, requireRow } from "./values";

export interface StateDoc {
  version: number;
  content: string;
  createdAt: string;
}

interface StateDocRow {
  version: number;
  content: string;
  created_at: string;
}

function toStateDoc(row: StateDocRow): StateDoc {
  return { version: row.version, content: row.content, createdAt: row.created_at };
}

/** Bản trạng thái hiện hành, null nếu chưa có. */
export async function getStateDoc(db: D1Database): Promise<StateDoc | null> {
  const row = await db
    .prepare("SELECT * FROM state_doc ORDER BY version DESC LIMIT 1")
    .first<StateDocRow>();
  return row ? toStateDoc(row) : null;
}

/** Ghi bản mới làm bản hiện hành; bản cũ vẫn giữ trong lịch sử. */
export async function saveStateDoc(
  db: D1Database,
  content: string,
  now: Date = new Date(),
): Promise<StateDoc> {
  const row = await db
    .prepare("INSERT INTO state_doc (content, created_at) VALUES (?, ?) RETURNING *")
    .bind(content, now.toISOString())
    .first<StateDocRow>();
  return toStateDoc(requireRow(row));
}

/** Lịch sử phiên bản, mới nhất trước (gồm cả bản hiện hành). */
export async function listStateDocVersions(db: D1Database, limit = 10): Promise<StateDoc[]> {
  const { results } = await db
    .prepare("SELECT * FROM state_doc ORDER BY version DESC LIMIT ?")
    .bind(assertLimit(limit))
    .all<StateDocRow>();
  return results.map(toStateDoc);
}
