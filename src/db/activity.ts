import { assertLocalDate } from "./values";

/**
 * Các ngày local có hoạt động (có check-in của `authorId` hoặc có việc xong),
 * không trùng, cũ nhất trước. Dùng để tính streak.
 * `authorId` là COACHEE_USER_ID; mọi việc đều thuộc người đó nên không lọc theo người.
 */
export async function listActivityDates(
  db: D1Database,
  authorId: string,
  range: { from?: string; to?: string } = {},
): Promise<string[]> {
  const from = range.from === undefined ? "0000-00-00" : assertLocalDate(range.from);
  const to = range.to === undefined ? "9999-99-99" : assertLocalDate(range.to);
  const { results } = await db
    .prepare(
      `SELECT local_date AS day FROM checkins
         WHERE author_id = ?1 AND local_date BETWEEN ?2 AND ?3
       UNION
       SELECT done_date AS day FROM tasks
         WHERE status = 'done' AND done_date BETWEEN ?2 AND ?3
       ORDER BY day`,
    )
    .bind(authorId, from, to)
    .all<{ day: string }>();
  return results.map((row) => row.day);
}
