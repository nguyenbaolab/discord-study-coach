import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { executeTool, localTimeToUtc, type ToolContext } from "../../src/ai";
import { addToArchive, createTask, getTask, listOpenTasks } from "../../src/db";

// 12:00 ở Helsinki (mùa đông, UTC+2).
const NOW = new Date("2026-12-01T10:00:00.000Z");
const context = (): ToolContext => ({ db: env.DB, timeZone: "Europe/Helsinki", now: NOW });

async function run(name: string, input: unknown) {
  const outcome = await executeTool(name, input, context());
  return { ...outcome, data: JSON.parse(outcome.content) };
}

describe("localTimeToUtc", () => {
  const utc = (date: string, time: string) =>
    localTimeToUtc(date, time, "Europe/Helsinki").toISOString();

  it("handles winter and summer time", () => {
    expect(utc("2026-12-01", "15:00")).toBe("2026-12-01T13:00:00.000Z");
    expect(utc("2026-07-01", "15:00")).toBe("2026-07-01T12:00:00.000Z");
    expect(utc("2026-12-01", "0:30")).toBe("2026-11-30T22:30:00.000Z");
  });

  it("handles DST transitions", () => {
    // 29/03/2026: 03:00 nhảy lên 04:00.
    expect(utc("2026-03-29", "02:59")).toBe("2026-03-29T00:59:00.000Z");
    expect(utc("2026-03-29", "03:30")).toBe("2026-03-29T01:30:00.000Z");
    // 25/10/2026: 03:00-03:59 lặp lại, lấy lần đầu.
    expect(utc("2026-10-25", "03:30")).toBe("2026-10-25T00:30:00.000Z");
    expect(utc("2026-10-25", "04:00")).toBe("2026-10-25T02:00:00.000Z");
  });

  it("rejects invalid input", () => {
    expect(() => utc("2026-12-01", "25:00")).toThrow(RangeError);
    expect(() => utc("2026-12-01", "3pm")).toThrow(RangeError);
    expect(() => utc("2026-02-30", "10:00")).toThrow(RangeError);
  });
});

describe("executeTool", () => {
  it("adds a task with a reminder converted to UTC", async () => {
    const outcome = await run("add_task", {
      title: "Nộp bài",
      remind_at_local: "15:00",
      estimate_minutes: 30,
      complexity: 1,
    });
    expect(outcome).toMatchObject({ isError: false, tasksChanged: true });
    expect(outcome.data.task.remind_at_local).toBe("2026-12-01 15:00");
    expect(await listOpenTasks(env.DB)).toMatchObject([
      { remindAt: "2026-12-01T13:00:00.000Z", estimateMinutes: 30, complexity: 1 },
    ]);
  });

  it("rejects bad input without writing", async () => {
    for (const input of [
      {},
      { title: "a", due_date: "thứ Sáu" },
      { title: "a", complexity: 5 },
      { title: "a", estimate_minutes: -1 },
      { title: "a", remind_at_local: "chiều" },
      { title: "a", remind_at_local: "2026-11-01 10:00" },
      null,
    ]) {
      expect(await run("add_task", input)).toMatchObject({ isError: true, tasksChanged: false });
    }
    expect((await run("toString", {})).isError).toBe(true);
    expect(await listOpenTasks(env.DB)).toEqual([]);
  });

  it("asks again when several tasks or only a partial match", async () => {
    await createTask(env.DB, { title: "Đọc chương 1" });
    await createTask(env.DB, { title: "Đọc chương 2" });
    const several = await run("complete_task", { task: "đọc chương" });
    expect(several).toMatchObject({ isError: false, tasksChanged: false });
    expect(several.data.status).toBe("need_clarification");
    expect(several.data.candidates).toHaveLength(2);

    const partial = await run("complete_task", { task: "chương mười" });
    expect(partial.data.status).toBe("need_clarification");
    expect(await listOpenTasks(env.DB)).toHaveLength(2);
  });

  it("completes by id or exact title", async () => {
    const first = await createTask(env.DB, { title: "Ôn thi" });
    await createTask(env.DB, { title: "Ôn thi giữa kỳ" });
    expect((await run("complete_task", { task: "Ôn thi" })).data.task.id).toBe(first.id);
    expect((await run("complete_task", { task: String(first.id + 1) })).data.status).toBe(
      "completed",
    );
    expect((await run("complete_task", { task: "#999" })).isError).toBe(true);
  });

  it("updates estimate, complexity and due date", async () => {
    const task = await createTask(env.DB, {
      title: "Viết luận",
      dueDate: "2026-12-05",
      estimateMinutes: 60,
      complexity: 2,
    });
    await run("update_task", { task: "viết luận", estimate_minutes: 120, complexity: 3 });
    await run("update_task", { task: "viết luận", due_date: "none" });
    expect(await getTask(env.DB, task.id)).toMatchObject({
      estimateMinutes: 120,
      complexity: 3,
      dueDate: null,
    });
    expect((await run("update_task", { task: "viết luận" })).isError).toBe(true);
  });

  it("sets a reminder today, or tomorrow when the time has passed", async () => {
    const task = await createTask(env.DB, { title: "Gọi điện" });
    await run("set_reminder", { task: "gọi điện", time: "15:00" });
    expect((await getTask(env.DB, task.id))!.remindAt).toBe("2026-12-01T13:00:00.000Z");
    await run("set_reminder", { task: "gọi điện", time: "09:00" });
    expect((await getTask(env.DB, task.id))!.remindAt).toBe("2026-12-02T07:00:00.000Z");
    expect(
      await run("set_reminder", { task: "gọi điện", time: "09:00", date: "2026-12-01" }),
    ).toMatchObject({ isError: true });
  });

  it("searches the archive", async () => {
    await addToArchive(env.DB, { content: "Đã ôn xong giải tích" }, NOW);
    const outcome = await run("search_archive", { query: "giai tich" });
    expect(outcome.data.results).toMatchObject([
      { date: "2026-12-01", content: "Đã ôn xong giải tích" },
    ]);
  });

  it("reports suggest_next as unavailable or failing without a ranker", async () => {
    expect((await run("suggest_next", {})).isError).toBe(true);
  });
});
