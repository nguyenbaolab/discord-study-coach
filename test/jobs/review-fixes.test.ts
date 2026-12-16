// Review follow-ups: pause, one standing task per day, committed progress, noon retry.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeTool } from "../../src/ai";
import { claimJob, createTask, getTask, listActivityDates, listOpenTasks, setSetting } from "../../src/db";
import { foldVietnamese } from "../../src/db/text";
import { addDays } from "../../src/logic";
import { helsinki } from "../logic/helpers";
import { CHECKIN, COACHEE, createWorld } from "./harness";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const draws = () =>
  listOpenTasks(env.DB).then((tasks) => tasks.filter((task) => foldVietnamese(task.title) === "ve"));

describe("pause", () => {
  it("stops progress checks and overdue reminders, and moves deadlines when she is sick", async () => {
    const world = createWorld();
    const late = await createTask(env.DB, { title: "Nộp bài", dueDate: "2026-11-30" });
    const today = await createTask(env.DB, { title: "Vẽ", dueDate: "2026-12-01" });
    const yesterday = await createTask(env.DB, { title: "Vẽ", dueDate: "2026-11-30" });
    const later = await createTask(env.DB, { title: "Viết luận", dueDate: "2026-12-10" });
    const now = helsinki("2026-12-01", "10:00");
    const paused = await executeTool(
      "pause_schedule",
      { reason: "sick" },
      { db: env.DB, timeZone: "Europe/Helsinki", now },
    );
    expect(JSON.parse(paused.content).deadlines_moved).toBe(3);
    expect(await getTask(env.DB, later.id)).toMatchObject({ dueDate: "2026-12-10" });
    expect(await getTask(env.DB, late.id)).toMatchObject({ dueDate: "2026-12-02" });
    const openDraw = await draws();
    expect(openDraw).toHaveLength(1);
    expect(openDraw[0]).toMatchObject({ dueDate: "2026-12-02" });
    const other =
      openDraw[0]!.id === today.id ? yesterday.id : today.id;
    expect((await getTask(env.DB, other))?.status).toBe("expired");

    for (const time of ["12:00", "15:00", "18:00", "21:00"]) {
      await world.tick("2026-12-01", time);
    }
    expect(world.rest.sent(CHECKIN)).toEqual([]);
  });

  it("stops the same messages for 24 hours of crisis and leaves deadlines", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, { title: "Nộp bài", dueDate: "2026-11-30" });
    const now = helsinki("2026-12-01", "10:00");
    await executeTool(
      "pause_schedule",
      { reason: "crisis" },
      { db: env.DB, timeZone: "Europe/Helsinki", now },
    );
    expect(await getTask(env.DB, task.id)).toMatchObject({ dueDate: "2026-11-30", status: "open" });
    await world.tick("2026-12-01", "15:00");
    await world.tick("2026-12-01", "15:10");
    expect(world.rest.sent(CHECKIN)).toEqual([]);

    await setSetting(
      env.DB,
      "schedule_pause",
      JSON.stringify({ kind: "crisis", until: "2020-01-01T00:00:00.000Z" }),
      now,
    );
    await world.tick("2026-12-01", "18:00");
    expect(world.rest.sent(CHECKIN)[0]).toContain("18:00.");
  });
});

describe("standing tasks", () => {
  it("keeps one open row per day and completes today's drawing", async () => {
    const world = createWorld();
    let date = "2026-12-01";
    const ids: number[] = [];
    for (let day = 0; day < 7; day++) {
      const task = await createTask(env.DB, { title: "Vẽ", dueDate: date });
      await createTask(env.DB, { title: "Học tiếng Phần", dueDate: date });
      ids.push(task.id);
      date = addDays(date, 1);
    }
    const now = helsinki("2026-12-07", "10:00");
    const done = await executeTool(
      "complete_task",
      { task: "xong vẽ" },
      { db: env.DB, timeZone: "Europe/Helsinki", now },
    );
    expect(JSON.parse(done.content)).toMatchObject({ status: "completed", task: { id: ids[6] } });

    await world.tick("2026-12-07", "09:00");
    const openDraw = await draws();
    expect(openDraw).toEqual([]);
    const finnish = (await listOpenTasks(env.DB)).filter((task) => task.title === "Học tiếng Phần");
    expect(finnish).toMatchObject([{ dueDate: "2026-12-07" }]);
    expect(await listActivityDates(env.DB, COACHEE)).toEqual(["2026-12-07"]);
    expect((await getTask(env.DB, ids[0]!))?.status).toBe("expired");
  });

  it("adopts an existing drawing instead of inserting another", async () => {
    const world = createWorld();
    const lower = await createTask(env.DB, { title: "vẽ", dueDate: "2026-12-01" });
    const undated = await createTask(env.DB, { title: "Vẽ" });
    await world.tick("2026-12-01", "09:00");
    const open = await draws();
    expect(open).toMatchObject([{ id: lower.id, dueDate: "2026-12-01" }]);
    expect((await getTask(env.DB, undated.id))?.status).toBe("expired");
  });

  it("adopts an undated drawing and does not create a second one after it is done", async () => {
    const world = createWorld();
    const undated = await createTask(env.DB, { title: "Vẽ" });
    await world.tick("2026-12-01", "09:00");
    expect(await getTask(env.DB, undated.id)).toMatchObject({ dueDate: "2026-12-01", status: "open" });
    await executeTool(
      "complete_task",
      { task: String(undated.id) },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "10:00") },
    );
    await world.tick("2026-12-01", "12:00");
    expect(await draws()).toEqual([]);
  });

  it("creates the task when a standing claim was left behind", async () => {
    const world = createWorld();
    await claimJob(env.DB, "standing:2026-12-01:draw", helsinki("2026-12-01", "08:50"));
    await world.tick("2026-12-01", "09:00");
    expect(await draws()).toMatchObject([{ title: "Vẽ", dueDate: "2026-12-01" }]);
  });

  it("does not create a drawing over a claim that is still fresh", async () => {
    const world = createWorld();
    await claimJob(env.DB, "standing:2026-12-01:draw", helsinki("2026-12-01", "08:59"));
    await world.tick("2026-12-01", "09:00");
    expect(await draws()).toEqual([]);
  });
});

describe("committed progress and the noon retry", () => {
  it("asks about the committed task at the next progress check", async () => {
    const world = createWorld();
    const task = await createTask(env.DB, { title: "Vẽ phác" });
    await executeTool(
      "commit_task",
      { task: "Vẽ phác", finish_by: "16:00" },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "10:00") },
    );
    await world.tick("2026-12-01", "15:00");
    expect(world.rest.sent(CHECKIN)[0]).toContain(`Việc #${task.id} Vẽ phác, chốt xong lúc 16:00`);
    await executeTool(
      "complete_task",
      { task: String(task.id) },
      { db: env.DB, timeZone: "Europe/Helsinki", now: helsinki("2026-12-01", "16:00") },
    );
    await world.tick("2026-12-01", "18:00");
    expect(world.rest.sent(CHECKIN)[1]).not.toContain("Vẽ phác");
  });

  it("retries the noon question after a failed send and not later in the lunch break", async () => {
    const world = createWorld();
    world.rest.fail("send", CHECKIN);
    await world.tick("2026-12-01", "12:00");
    expect(world.rest.sent(CHECKIN)).toEqual([]);
    await world.tick("2026-12-01", "12:10");
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
    expect(world.rest.sent(CHECKIN)[0]).toContain("12:00.");
    await world.tick("2026-12-01", "13:00");
    expect(world.rest.sent(CHECKIN)).toHaveLength(1);
  });

  it("still sends the 09:00 lock when the old morning key was already claimed", async () => {
    const world = createWorld();
    await claimJob(env.DB, "checkin-morning:2026-12-01", helsinki("2026-12-01", "08:00"));
    await world.tick("2026-12-01", "09:00");
    expect(world.rest.sent(CHECKIN)[0]).toContain("Chốt việc hôm nay");
  });
});
