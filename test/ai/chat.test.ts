import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  CHAT_ERROR_AFTER_CHANGE_REPLY,
  CHAT_ERROR_REPLY,
  CHAT_UNFINISHED_REPLY,
  MAX_CHAT_TURNS,
  runChat,
  TONE_RULES,
  type ChatDeps,
  type ContentBlock,
  type MessageRequest,
  type ToolResultBlock,
} from "../../src/ai";
import { createTask, listOpenTasks, listTasksDoneBetween } from "../../src/db";
import { chatEnv, errorReply, fakeFetch, textReply, toolReply } from "./fake";

const NOW = new Date("2026-12-01T10:00:00.000Z");

const chat = (fake: ReturnType<typeof fakeFetch>, deps: ChatDeps = {}, userMessage = "chào") =>
  runChat({
    env: chatEnv(),
    contextText: "Việc đang tập trung: luận văn",
    userMessage,
    channel: "3",
    deps: { ...fake.deps, now: () => NOW, ...deps },
  });

function lastResults(request: MessageRequest): ToolResultBlock[] {
  return request.messages.at(-1)!.content as ToolResultBlock[];
}

describe("runChat", () => {
  it("replies with text and sends persona, tools and context", async () => {
    const fake = fakeFetch(() => textReply("Chào bạn 💛"));
    expect(await chat(fake)).toEqual({ reply: "Chào bạn 💛", tasksChanged: false });

    const request = fake.requests[0]!;
    expect(request.model).toBe("claude-haiku-5-5");
    expect(request.system![0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(request.system![0]!.text).toContain(TONE_RULES);
    for (const rule of ["Không mỉa mai", "khủng hoảng tinh thần", "Không gợi ý nghỉ", "3 thành viên", "kênh đều chung"]) {
      expect(request.system![0]!.text).toContain(rule);
    }
    const content = request.messages[0]!.content as ContentBlock[];
    const sent = JSON.stringify(content);
    expect(sent).toContain("Việc đang tập trung: luận văn");
    expect(sent).toContain("2026-12-01 12:00");
    expect(sent).toContain("#trò-chuyện");
    // Không có hàm xếp hạng thì không đưa suggest_next.
    expect(request.tools!.map((tool) => tool.name)).toEqual([
      "add_task",
      "list_tasks",
      "complete_task",
      "update_task",
      "pause_schedule",
      "commit_task",
      "set_reminder",
      "search_archive",
    ]);
  });

  it("runs add -> list -> done through the tool loop", async () => {
    const fake = fakeFetch(
      () =>
        toolReply([
          "add_task",
          { title: "Đọc chương 3", due_date: "2026-12-04", estimate_minutes: 60, complexity: 2 },
        ]),
      () => toolReply(["list_tasks", {}]),
      () => toolReply(["complete_task", { task: "đọc chương 3" }]),
      () => textReply("Xong rồi nè!"),
    );
    expect(await chat(fake)).toEqual({ reply: "Xong rồi nè!", tasksChanged: true });

    expect(await listOpenTasks(env.DB)).toEqual([]);
    const done = await listTasksDoneBetween(env.DB, "2026-12-01", "2026-12-01");
    expect(done).toMatchObject([{ title: "Đọc chương 3", estimateMinutes: 60, complexity: 2 }]);

    expect(fake.requests).toHaveLength(4);
    const listed = JSON.parse(lastResults(fake.requests[2]!)[0]!.content);
    expect(listed.tasks).toMatchObject([{ title: "Đọc chương 3", due_date: "2026-12-04" }]);
    // Lịch sử chỉ nối thêm và giữ nguyên khối thinking.
    const final = fake.requests[3]!.messages;
    expect(final.slice(0, 3)).toEqual(fake.requests[1]!.messages);
    expect((final[1]!.content as ContentBlock[])[0]!.type).toBe("thinking");
    expect(fake.requests[3]!.system).toEqual(fake.requests[0]!.system);
  });

  it("returns every parallel tool result in one user message", async () => {
    const fake = fakeFetch(
      () => toolReply(["add_task", { title: "A" }], ["nope", {}]),
      () => textReply("ok"),
    );
    await chat(fake);
    expect(lastResults(fake.requests[1]!)).toMatchObject([
      { type: "tool_result" },
      { type: "tool_result", is_error: true },
    ]);
  });

  it("limits the number of turns and forces text on the last one", async () => {
    const fake = fakeFetch(() => toolReply(["list_tasks", {}]));
    expect(await chat(fake)).toEqual({ reply: CHAT_UNFINISHED_REPLY, tasksChanged: false });
    expect(fake.requests).toHaveLength(MAX_CHAT_TURNS);
    expect(fake.requests.map((request) => request.tool_choice!.type)).toEqual([
      "auto",
      "auto",
      "auto",
      "auto",
      "none",
    ]);
  });

  it("does not run tools requested on the last turn", async () => {
    const fake = fakeFetch(() => toolReply(["add_task", { title: "Lặp" }]));
    await chat(fake);
    expect(await listOpenTasks(env.DB)).toHaveLength(MAX_CHAT_TURNS - 1);
  });

  it("falls back to a friendly reply when the API fails", async () => {
    const fake = fakeFetch(() => errorReply(529));
    expect(await chat(fake)).toEqual({ reply: CHAT_ERROR_REPLY, tasksChanged: false });
    expect(fake.requests).toHaveLength(3);
  });

  it("reports saved changes when the API fails after a tool ran", async () => {
    const fake = fakeFetch(
      () => toolReply(["add_task", { title: "A" }]),
      () => errorReply(400),
    );
    expect(await chat(fake)).toEqual({ reply: CHAT_ERROR_AFTER_CHANGE_REPLY, tasksChanged: true });
  });

  it("falls back on refusal or empty text, and clamps long replies", async () => {
    expect((await chat(fakeFetch(() => textReply("no", "refusal")))).reply).toBe(
      CHAT_UNFINISHED_REPLY,
    );
    expect((await chat(fakeFetch(() => textReply("")))).reply).toBe(CHAT_UNFINISHED_REPLY);
    const long = await chat(fakeFetch(() => textReply("a ".repeat(2000))));
    expect(long.reply.length).toBeLessThanOrEqual(2000);
  });

  it("offers suggest_next and keeps the ranker's order", async () => {
    await createTask(env.DB, { title: "Một" });
    await createTask(env.DB, { title: "Hai" });
    const fake = fakeFetch(
      () => toolReply(["suggest_next", { available_minutes: 30 }]),
      () => textReply("Làm Hai trước nhé"),
    );
    const seen: (number | null)[] = [];
    const result = await chat(fake, {
      rankNextTasks: (tasks, context) => {
        seen.push(context.availableMinutes);
        return [...tasks].reverse();
      },
    });
    expect(result.tasksChanged).toBe(false);
    expect(seen).toEqual([30]);
    expect(fake.requests[0]!.tools!.map((tool) => tool.name)).toContain("suggest_next");
    const output = JSON.parse(lastResults(fake.requests[1]!)[0]!.content);
    expect(output.suggestions.map((task: { title: string }) => task.title)).toEqual(["Hai", "Một"]);
  });
});
