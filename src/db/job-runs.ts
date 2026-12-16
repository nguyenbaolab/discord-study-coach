/**
 * Giành quyền chạy một job. True nếu đây là lần đầu của `jobKey`, false nếu đã có.
 * Ví dụ key: "checkin:morning:2026-12-01". Nguyên tử, an toàn khi cron chạy chồng.
 */
export async function claimJob(
  db: D1Database,
  jobKey: string,
  now: Date = new Date(),
): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO job_runs (job_key, ran_at) VALUES (?, ?)
       ON CONFLICT (job_key) DO NOTHING RETURNING job_key`,
    )
    .bind(jobKey, now.toISOString())
    .first();
  return row !== null;
}

export async function getJobRanAt(db: D1Database, jobKey: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT ran_at FROM job_runs WHERE job_key = ?")
    .bind(jobKey)
    .first<{ ran_at: string }>();
  return row?.ran_at ?? null;
}

/** Trả lại quyền khi job đã claim nhưng gửi thất bại, để lần cron sau thử lại. */
export async function releaseJob(db: D1Database, jobKey: string): Promise<void> {
  await db.prepare("DELETE FROM job_runs WHERE job_key = ?").bind(jobKey).run();
}
