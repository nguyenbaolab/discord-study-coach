// 0003 rebuilds the tasks table: rows from before it must survive unchanged.
import { applyD1Migrations, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

it("keeps existing tasks and accepts the new status", async () => {
  await reset();
  const all = env.TEST_MIGRATIONS;
  const before = all.filter((migration) => !migration.name.startsWith("0003"));
  const last = all.filter((migration) => migration.name.startsWith("0003"));
  expect(last).toHaveLength(1);

  await applyD1Migrations(env.DB, before);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO tasks (title, due_date, status, created_at, done_at, done_date, remind_at, estimate_minutes, complexity)
       VALUES ('open one', '2026-12-05', 'open', '2026-12-01T08:00:00.000Z', NULL, NULL, '2026-12-04T10:00:00.000Z', 30, 2)`,
    ),
    env.DB.prepare(
      `INSERT INTO tasks (title, status, created_at, done_at, done_date)
       VALUES ('done one', 'done', '2026-12-01T08:00:00.000Z', '2026-12-01T09:00:00.000Z', '2026-12-01')`,
    ),
    env.DB.prepare(
      `INSERT INTO tasks (title, due_date, status, created_at)
       VALUES ('expired one', '2026-11-30', 'expired', '2026-11-30T08:00:00.000Z')`,
    ),
  ]);

  await applyD1Migrations(env.DB, [...before, ...last]);

  const rows = await env.DB.prepare("SELECT * FROM tasks ORDER BY id").all();
  expect(rows.results).toMatchObject([
    {
      id: 1,
      title: "open one",
      due_date: "2026-12-05",
      status: "open",
      remind_at: "2026-12-04T10:00:00.000Z",
      estimate_minutes: 30,
      complexity: 2,
      reset_at: null,
    },
    { id: 2, title: "done one", status: "done", done_date: "2026-12-01", reset_at: null },
    { id: 3, title: "expired one", status: "expired", reset_at: null },
  ]);

  await env.DB.prepare(
    "UPDATE tasks SET status = 'reset', reset_at = '2026-12-02T00:00:00.000Z' WHERE id = 1",
  ).run();
  const next = await env.DB.prepare(
    "INSERT INTO tasks (title, created_at) VALUES ('new', '2026-12-02T00:00:00.000Z') RETURNING id",
  ).first<{ id: number }>();
  expect(next?.id).toBe(4);
  await expect(
    env.DB.prepare("UPDATE tasks SET status = 'bogus' WHERE id = 1").run(),
  ).rejects.toThrow();

  const indexes = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tasks' AND name LIKE 'tasks_%' ORDER BY name",
  ).all<{ name: string }>();
  expect(indexes.results.map((row) => row.name)).toEqual([
    "tasks_done_date",
    "tasks_pending_reminder",
    "tasks_status_due",
  ]);
});
