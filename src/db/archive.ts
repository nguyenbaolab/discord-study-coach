import { replaceDStroke, words } from "./text";
import { assertLimit, requireRow } from "./values";

// Không có hàm xoá: dữ liệu lưu trữ không bao giờ bị xoá (trigger trong DB cũng chặn).

export interface ArchiveEntry {
  id: number;
  content: string;
  tags: string[];
  createdAt: string;
}

interface ArchiveRow {
  id: number;
  content: string;
  tags: string;
  created_at: string;
}

const MAX_QUERY_WORDS = 16;

function toEntry(row: ArchiveRow): ArchiveEntry {
  return {
    id: row.id,
    content: row.content,
    tags: row.tags === "" ? [] : row.tags.split(" "),
    createdAt: row.created_at,
  };
}

// Tag lưu cách nhau bằng dấu cách, nên khoảng trắng bên trong một tag đổi thành "-".
function joinTags(tags: string[]): string {
  const cleaned = tags
    .map((tag) => tag.normalize("NFC").trim().replace(/\s+/g, "-"))
    .filter((tag) => tag !== "");
  return [...new Set(cleaned)].join(" ");
}

export async function addToArchive(
  db: D1Database,
  input: { content: string; tags?: string[] },
  now: Date = new Date(),
): Promise<ArchiveEntry> {
  const row = await db
    .prepare("INSERT INTO archive (content, tags, created_at) VALUES (?, ?, ?) RETURNING *")
    .bind(input.content.normalize("NFC"), joinTags(input.tags ?? []), now.toISOString())
    .first<ArchiveRow>();
  return toEntry(requireRow(row));
}

/**
 * Tìm theo từ khoá trong nội dung và tag, không phân biệt hoa thường và dấu, liên quan nhất trước.
 * Ưu tiên mục chứa mọi từ; nếu không có thì lấy mục chứa ít nhất một từ.
 * Input tuỳ ý đều an toàn: chỉ giữ chữ và số, mỗi từ được bọc ngoặc kép nên
 * cú pháp FTS5 (AND, OR, NEAR, *, :, ") không có tác dụng.
 */
export async function searchArchive(
  db: D1Database,
  query: string,
  options: { limit?: number } = {},
): Promise<ArchiveEntry[]> {
  const limit = assertLimit(options.limit ?? 10);
  const terms = words(replaceDStroke(query.normalize("NFC")))
    .slice(0, MAX_QUERY_WORDS)
    .map((word) => `"${word}"`);
  if (terms.length === 0) return [];

  const run = async (match: string): Promise<ArchiveEntry[]> => {
    const { results } = await db
      .prepare(
        `SELECT archive.* FROM archive_fts
         JOIN archive ON archive.id = archive_fts.rowid
         WHERE archive_fts MATCH ?
         ORDER BY archive_fts.rank, archive.id DESC LIMIT ?`,
      )
      .bind(match, limit)
      .all<ArchiveRow>();
    return results.map(toEntry);
  };

  const all = await run(terms.join(" "));
  if (all.length > 0 || terms.length === 1) return all;
  return run(terms.join(" OR "));
}
