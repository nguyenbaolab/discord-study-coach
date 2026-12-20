import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { completeTask, createTask, getSetting, getTask, listOpenTasks, setSetting } from "../../src/db";
import { COMMANDS } from "../../src/discord";
import type { Env } from "../../src/env";
import { createClient, type MessageReply, taskCommand } from "./helpers";

// 12:00 on Tuesday 2026-12-01 in Helsinki.
const NOW = new Date("2026-12-01T10:00:00.000Z");

let client: Awaited<ReturnType<typeof createClient>>;
beforeAll(async () => {
  client = await createClient();
});

const resetCommand = { type: 2, data: { name: "reset" } };

async function run(payload: unknown, onTasksChanged?: (env: Env) => unknown) {
  const response = await client.send(payload, { now: () => NOW, onTasksChanged });
  expect(response.status).toBe(200);
  return (await response.json<MessageReply>()).data;
}

describe("/reset", () => {
  it("is registered", () => {
    const command = COMMANDS.find((item) => item.name === "reset");
    expect(command).toMatchObject({ type: 1 });
    expect(command?.options).toBeUndefined();
  });

  it("resets at once without asking, keeps done work, and refreshes the board", async () => {
    const first = await createTask(env.DB, { title: "Đọc chương 3" });
    const second = await createTask(env.DB, { title: "Nộp bài", dueDate: "2026-12-02" });
    const finished = await createTask(env.DB, { title: "Gửi email" });
    await completeTask(env.DB, finished.id, { doneDate: "2026-12-01", now: NOW });
    const onTasksChanged = vi.fn();

    const reply = await run(resetCommand, onTasksChanged);

    expect(reply.content).toBe("Đã xoá sổ 2 việc cũ. Hôm nay có việc gì?");
    expect(reply.flags).toBeUndefined();
    expect(onTasksChanged).toHaveBeenCalledExactlyOnceWith(client.env);
    expect(await listOpenTasks(env.DB)).toEqual([]);
    expect(await getTask(env.DB, first.id)).toMatchObject({
      status: "reset",
      resetAt: NOW.toISOString(),
    });
    expect(await getTask(env.DB, second.id)).toMatchObject({ status: "reset", dueDate: "2026-12-02" });
    expect(await getTask(env.DB, finished.id)).toMatchObject({ status: "done" });
  });

  it("says so when nothing is open and does not touch the board", async () => {
    const onTasksChanged = vi.fn();
    const reply = await run(resetCommand, onTasksChanged);
    expect(reply.content).toBe("Không có việc nào đang mở. Hôm nay có việc gì?");
    expect(onTasksChanged).not.toHaveBeenCalled();
  });

  it("settles a waiting confirmation", async () => {
    await createTask(env.DB, { title: "Đọc sách" });
    await setSetting(
      env.DB,
      "reset_pending",
      JSON.stringify({ channelId: "30", expiresAt: "2026-12-01T10:05:00.000Z" }),
      NOW,
    );
    await run(resetCommand);
    expect(await getSetting(env.DB, "reset_pending")).toBeNull();
  });

  it("does not offer a reset task to /task list, /task next or /task done", async () => {
    const task = await createTask(env.DB, { title: "Việc cũ xyz" });
    await run(resetCommand);
    expect((await run(taskCommand("list"))).content).toBe("Không còn việc đang chờ.");
    expect((await run(taskCommand("next"))).content).toBe("Không còn việc đang chờ.");
    const byId = await run(taskCommand("done", { task: String(task.id) }));
    expect(byId.flags).toBe(64);
    expect(byId.content).toContain("xoá sổ");
    const byName = await run(taskCommand("done", { task: "Việc cũ xyz" }));
    expect(byName.content).toContain("Không thấy việc chưa xong");
    expect(await getTask(env.DB, task.id)).toMatchObject({ status: "reset", doneAt: null });
  });

  it("new work after /reset behaves as usual", async () => {
    await createTask(env.DB, { title: "Việc cũ" });
    await run(resetCommand);
    const added = await run(taskCommand("add", { title: "Việc mới" }));
    expect(added.content).toContain("Việc mới");
    const done = await run(taskCommand("done", { task: "Việc mới" }));
    expect(done.content).toContain("Xong:");
  });
});
