import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { addCheckin, completeTask, createTask, expireTask, getTask, listOpenTasks } from "../../src/db";
import { COMMANDS, type InteractionDeps, type RankNextTasks } from "../../src/discord";
import {
  COACHEE,
  createClient,
  doneAutocomplete,
  type MessageReply,
  streakCommand,
  taskCommand,
} from "./helpers";

// 12:00 ngày thứ Ba 2026-12-01 ở Helsinki.
const NOW = new Date("2026-12-01T10:00:00.000Z");
const EPHEMERAL = 64;

let client: Awaited<ReturnType<typeof createClient>>;
beforeAll(async () => {
  client = await createClient();
});

async function run(payload: unknown, deps: InteractionDeps = {}) {
  const response = await client.send(payload, { now: () => NOW, ...deps });
  expect(response.status).toBe(200);
  return (await response.json<MessageReply>()).data;
}

describe("/task add", () => {
  it("adds a task with only a title and notifies", async () => {
    const onTasksChanged = vi.fn();
    const reply = await run(taskCommand("add", { title: "  Đọc   chương 3 " }), { onTasksChanged });
    expect(reply.flags).toBeUndefined();
    expect(reply.content).toContain("Đọc chương 3");
    expect(onTasksChanged).toHaveBeenCalledExactlyOnceWith(client.env);
    expect(await listOpenTasks(env.DB)).toMatchObject([
      { title: "Đọc chương 3", dueDate: null, remindAt: null, estimateMinutes: null },
    ]);
  });

  it("stores every option, reminding on the due date", async () => {
    const reply = await run(
      taskCommand("add", {
        title: "Nộp bài",
        due: "thứ 6",
        remind: "15:00",
        estimate: "2h",
        complexity: 3,
      }),
    );
    expect(await listOpenTasks(env.DB)).toMatchObject([
      {
        dueDate: "2026-12-04",
        remindAt: "2026-12-04T13:00:00.000Z",
        estimateMinutes: 120,
        complexity: 3,
      },
    ]);
    expect(reply.content).toContain("hạn T6 04/12 · 2 giờ · khó · ⏰ 15:00 T6 04/12");
  });

  it("says when a reminder inside 12:00–14:00 will be sent at 14:00", async () => {
    const reply = await run(taskCommand("add", { title: "Gọi", remind: "13:00" }));
    expect(reply.content).toContain("Nhắc sẽ gửi lúc 14:00");
  });

  it("without a due date reminds at the next occurrence of the time", async () => {
    await run(taskCommand("add", { title: "chiều nay", remind: "15:00" }));
    await run(taskCommand("add", { title: "sáng mai", remind: "08:00" }));
    expect((await listOpenTasks(env.DB)).map((task) => task.remindAt)).toEqual([
      "2026-12-01T13:00:00.000Z",
      "2026-12-02T06:00:00.000Z",
    ]);
  });

  it("uses the local date, not the UTC date", async () => {
    // 00:30 ngày 02/12 ở Helsinki.
    await run(taskCommand("add", { title: "a", due: "mai" }), {
      now: () => new Date("2026-12-01T22:30:00.000Z"),
    });
    expect((await listOpenTasks(env.DB))[0]?.dueDate).toBe("2026-12-03");
  });

  it.each([
    [{ title: "   " }, "tên việc"],
    [{ title: "a".repeat(201) }, "hơi dài"],
    [{ title: "a", due: "hôm nào đó" }, "Chưa hiểu hạn"],
    [{ title: "a", due: "2026-11-30" }, "đã qua"],
    [{ title: "a", remind: "25:00" }, "Chưa hiểu giờ"],
    [{ title: "a", due: "hôm nay", remind: "08:00" }, "đã qua"],
    [{ title: "a", estimate: "lâu lắm" }, "Chưa hiểu thời gian"],
    [{ title: "a", complexity: 5 }, "1 đến 3"],
  ] as [Record<string, string | number>, string][])(
    "rejects %j privately without writing",
    async (values, message) => {
      const onTasksChanged = vi.fn();
      const reply = await run(taskCommand("add", values), { onTasksChanged });
      expect(reply.flags).toBe(EPHEMERAL);
      expect(reply.content).toContain(message);
      expect(onTasksChanged).not.toHaveBeenCalled();
      expect(await listOpenTasks(env.DB)).toEqual([]);
    },
  );

  it("never pings and still replies when the callback fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const reply = await run(taskCommand("add", { title: "@everyone" }), {
      onTasksChanged: () => Promise.reject(new Error("boom")),
    });
    expect(reply.allowed_mentions).toEqual({ parse: [] });
    expect(reply.content).toContain("@everyone");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("/task done", () => {
  it("completes by id with the local date and notifies once", async () => {
    const task = await createTask(env.DB, { title: "a" });
    const onTasksChanged = vi.fn();
    const first = await run(taskCommand("done", { task: String(task.id) }), { onTasksChanged });
    expect(first.flags).toBeUndefined();
    expect(first.content).toContain("Xong:");
    expect(await getTask(env.DB, task.id)).toMatchObject({
      status: "done",
      doneDate: "2026-12-01",
    });

    const again = await run(taskCommand("done", { task: `#${task.id}` }), { onTasksChanged });
    expect(again.flags).toBe(EPHEMERAL);
    expect(again.content).toContain("đã xong từ trước");
    expect(onTasksChanged).toHaveBeenCalledTimes(1);
  });

  it("does not complete another task whose title contains a finished id", async () => {
    const done = await createTask(env.DB, { title: "a" });
    await completeTask(env.DB, done.id, { doneDate: "2026-12-01" });
    const other = await createTask(env.DB, { title: `bài ${done.id}` });
    await run(taskCommand("done", { task: String(done.id) }));
    expect((await getTask(env.DB, other.id))?.status).toBe("open");
  });

  it("completes an expired task instead of calling it already done", async () => {
    const task = await createTask(env.DB, { title: "Vẽ", dueDate: "2026-11-30" });
    await expireTask(env.DB, task.id);
    const reply = await run(taskCommand("done", { task: String(task.id) }));
    expect(reply.content).toContain("Xong:");
    expect(reply.content).not.toContain("đã xong từ trước");
    expect(await getTask(env.DB, task.id)).toMatchObject({ status: "done", doneDate: "2026-12-01" });
  });

  it("completes by a title ignoring diacritics", async () => {
    const task = await createTask(env.DB, { title: "Đọc sách Toán" });
    await createTask(env.DB, { title: "Giặt đồ" });
    await run(taskCommand("done", { task: "doc sach" }));
    expect((await getTask(env.DB, task.id))?.status).toBe("done");
    expect(await listOpenTasks(env.DB)).toHaveLength(1);
  });

  it("completes today's copy when older days share the title", async () => {
    const older = await createTask(env.DB, { title: "Vẽ", dueDate: "2026-11-30" });
    const today = await createTask(env.DB, { title: "Vẽ", dueDate: "2026-12-01" });
    await createTask(env.DB, { title: "Vẽ", dueDate: "2026-11-28" });
    const reply = await run(taskCommand("done", { task: "vẽ" }));
    expect(reply.content).toContain(`#${today.id}`);
    expect((await getTask(env.DB, today.id))?.status).toBe("done");
    expect((await getTask(env.DB, older.id))?.status).toBe("open");
  });

  it("asks instead of guessing when ambiguous or weak", async () => {
    await createTask(env.DB, { title: "bài tập 1" });
    await createTask(env.DB, { title: "bài tập 2" });
    for (const query of ["bài tập", "bài kiểm"]) {
      const reply = await run(taskCommand("done", { task: query }));
      expect(reply.flags).toBe(EPHEMERAL);
      expect(reply.content).toContain("Chưa chắc");
    }
    expect(await listOpenTasks(env.DB)).toHaveLength(2);
  });

  it("explains when nothing matches", async () => {
    for (const query of ["nấu ăn", "#99"]) {
      const reply = await run(taskCommand("done", { task: query }));
      expect(reply.flags).toBe(EPHEMERAL);
      expect(reply.content).toContain("Không thấy");
    }
  });

  it("autocompletes open tasks only, with the id as value", async () => {
    const done = await createTask(env.DB, { title: "đọc xong" });
    await completeTask(env.DB, done.id, { doneDate: "2026-12-01" });
    const read = await createTask(env.DB, { title: "Đọc sách", dueDate: "2026-12-04" });
    const long = await createTask(env.DB, { title: "x".repeat(150), dueDate: "2026-12-05" });

    const choices = async (value: string) => {
      const response = await client.send(doneAutocomplete(value), { now: () => NOW });
      const json = await response.json<{
        type: number;
        data: { choices: { name: string; value: string }[] };
      }>();
      expect(json.type).toBe(8);
      return json.data.choices;
    };

    const all = await choices("");
    expect(all.map((choice) => choice.value)).toEqual([String(read.id), String(long.id)]);
    expect(all[0]?.name).toBe(`#${read.id} Đọc sách (T6 04/12)`);
    expect(all[1]?.name.length).toBeLessThanOrEqual(100);
    expect((await choices("doc")).map((choice) => choice.value)).toEqual([String(read.id)]);
    expect(await choices("zzz")).toEqual([]);
  });

  it("caps autocomplete at 25 choices", async () => {
    for (let i = 0; i < 30; i++) await createTask(env.DB, { title: `việc ${i}` });
    for (const value of ["", "việc"]) {
      const response = await client.send(doneAutocomplete(value));
      const json = await response.json<{ data: { choices: unknown[] } }>();
      expect(json.data.choices).toHaveLength(25);
    }
  });
});

describe("/task list", () => {
  it("lists open tasks by due date", async () => {
    await createTask(env.DB, { title: "sau", dueDate: "2026-12-10" });
    await createTask(env.DB, { title: "cũ", dueDate: "2026-11-28" });
    const reply = await run(taskCommand("list"));
    expect(reply.content).toContain("(2)");
    expect(reply.content).toContain("(đã qua)");
    expect(reply.content.indexOf("cũ")).toBeLessThan(reply.content.indexOf("sau"));
  });

  it("says when there is nothing to do", async () => {
    expect((await run(taskCommand("list"))).content).toContain("Không còn việc");
  });

  it("stays within 2000 characters and says how many are hidden", async () => {
    for (let i = 0; i < 30; i++) await createTask(env.DB, { title: `${i} ${"y".repeat(150)}` });
    const { content } = await run(taskCommand("list"));
    expect(content.length).toBeLessThanOrEqual(2000);
    expect(content).toMatch(/và \d+ việc nữa\.$/);
  });
});

describe("/task next", () => {
  const byTitle = async () => {
    for (const title of ["a", "b", "c", "d"]) await createTask(env.DB, { title });
  };

  it("shows at most 3 tasks in the ranker's order", async () => {
    await byTitle();
    const rank = vi.fn<RankNextTasks>((tasks) => [...tasks].reverse());
    const { content } = await run(taskCommand("next"), { rankNextTasks: rank });
    expect(rank).toHaveBeenCalledWith(expect.any(Array), NOW);
    expect(content).toMatch(/1\. `#4` d\n2\. `#3` c\n3\. `#2` b\n/);
    expect(content).not.toContain("`#1`");
  });

  it("accepts ranked wrappers", async () => {
    await byTitle();
    const { content } = await run(taskCommand("next"), {
      rankNextTasks: (tasks) => tasks.slice(1, 3).map((task) => ({ task, score: 1 })),
    });
    expect(content).toMatch(/1\. `#2` b\n2\. `#3` c\n/);
  });

  it("falls back to due order without a ranker", async () => {
    await createTask(env.DB, { title: "không hạn" });
    await createTask(env.DB, { title: "gấp", dueDate: "2026-12-02" });
    const { content } = await run(taskCommand("next"));
    expect(content).toMatch(/1\. `#2` gấp/);
  });

  it("skips the ranker when there is nothing open", async () => {
    const rank = vi.fn<RankNextTasks>(() => []);
    const { content } = await run(taskCommand("next"), { rankNextTasks: rank });
    expect(content).toContain("Không còn việc");
    expect(rank).not.toHaveBeenCalled();
  });

  it("handles an empty ranking and a throwing ranker", async () => {
    await byTitle();
    expect((await run(taskCommand("next"), { rankNextTasks: () => [] })).content).toContain(
      "Chưa có gợi ý",
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const reply = await run(taskCommand("next"), {
      rankNextTasks: () => {
        throw new Error("boom");
      },
    });
    expect(reply.flags).toBe(EPHEMERAL);
    expect(reply.content).toContain("trục trặc");
    error.mockRestore();
  });
});

describe("/streak", () => {
  it("combines the coachee's check-ins and finished tasks", async () => {
    await addCheckin(env.DB, {
      localDate: "2026-11-30",
      kind: "evening",
      content: "ok",
      authorId: COACHEE,
    });
    await addCheckin(env.DB, {
      localDate: "2026-11-29",
      kind: "evening",
      content: "người khác",
      authorId: "999",
    });
    expect((await run(streakCommand)).content).toContain("1 ngày");

    const task = await createTask(env.DB, { title: "a" });
    await completeTask(env.DB, task.id, { doneDate: "2026-12-01" });
    const { content } = await run(streakCommand);
    expect(content).toContain("2 ngày");
    expect(content).toContain("đã được tính");
  });

  it("states a zero streak without a pep talk", async () => {
    expect((await run(streakCommand)).content).toContain("0 ngày");
  });
});

describe("command definitions", () => {
  it("declares the commands the handler serves, required options first", () => {
    expect(COMMANDS.map((command) => command.name)).toEqual(["task", "streak", "reset"]);
    const subs = COMMANDS[0]!.options!;
    expect(subs.map((sub) => sub.name)).toEqual(["add", "done", "list", "next"]);
    for (const sub of subs) {
      const required = (sub.options ?? []).map((option) => option.required === true);
      expect(required).toEqual([...required].sort((a, b) => Number(b) - Number(a)));
      for (const item of [sub, ...(sub.options ?? [])]) {
        expect(item.description.length).toBeLessThanOrEqual(100);
      }
    }
  });

  it("answers unknown commands privately", async () => {
    expect((await run({ type: 2, data: { name: "nope" } })).flags).toBe(EPHEMERAL);
  });
});
