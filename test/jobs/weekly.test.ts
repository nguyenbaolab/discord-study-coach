// Tóm tắt Chủ nhật -> hỏi -> trả lời (rewriteState) hoặc quá hạn (fallbackState) -> lưu trữ.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addCheckin,
  completeTask,
  createTask,
  getLatestPendingQuestion,
  getStateDoc,
  getWeeklySummary,
  listStateDocVersions,
  saveStateDoc,
  searchArchive,
} from "../../src/db";
import { askWhatToKeep } from "../../src/ai";
import { WEEKLY_ANSWER_ACK } from "../../src/handlers/gateway-message";
import { SUMMARY_FAILED_NOTICE } from "../../src/jobs/weekly";
import { errorReply, textReply } from "../ai/fake";
import { COACHEE, OWNER, WEEKLY, createWorld, promptText } from "./harness";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const SUNDAY = "2026-12-06";
const MONDAY = "2026-12-07";
const SUMMARY = "Tuần này bạn đã làm được nhiều việc.";

type World = ReturnType<typeof createWorld>;

async function seed() {
  await saveStateDoc(env.DB, "## Ý chính\n- Đang tập trung môn đại số tuyến tính");
  const done = await createTask(env.DB, { title: "Nộp báo cáo thí nghiệm" });
  await completeTask(env.DB, done.id, {
    doneDate: "2026-12-03",
    now: new Date("2026-12-03T10:00:00.000Z"),
  });
  await createTask(env.DB, { title: "Ôn thi giữa kỳ", dueDate: "2026-12-11" });
  await addCheckin(env.DB, {
    localDate: "2026-11-02",
    kind: "evening",
    content: "Hôm nay đọc về ma trận nghịch đảo",
    authorId: COACHEE,
  });
}

/** Chủ nhật: check-in tối lúc 21:00, rồi tóm tắt lúc 21:30. */
async function runSunday(world: World): Promise<void> {
  await world.tick(SUNDAY, "21:00");
  world.replies.push(() => textReply(SUMMARY));
  await world.tick(SUNDAY, "21:30");
}

const modelsUsed = (world: World) => world.ai.requests.map((r) => r.model);
const archived = async () => {
  const { results } = await env.DB.prepare("SELECT content FROM archive ORDER BY id").all<{
    content: string;
  }>();
  return results.map((row) => row.content);
};
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

describe("tóm tắt tuần", () => {
  it("gửi tóm tắt bằng Sonnet rồi hỏi, hạn trả lời 20:00 thứ Hai", async () => {
    await seed();
    const world = createWorld();

    await runSunday(world);
    await world.tick(SUNDAY, "21:35");
    await world.tick(SUNDAY, "22:00");

    expect(world.rest.sent(WEEKLY)).toEqual([SUMMARY, askWhatToKeep()]);
    expect(modelsUsed(world)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    expect(promptText(world.ai.requests[1]!)).toContain("Nộp báo cáo thí nghiệm (xong 2026-12-03)");
    expect(await getWeeklySummary(env.DB, "2026-11-30")).toMatchObject({ content: SUMMARY });
    expect(await getLatestPendingQuestion(env.DB, "weekly_keep")).toMatchObject({
      status: "open",
      refKey: "2026-11-30",
      channelId: WEEKLY,
      // 20:00 ở Helsinki, mùa đông (UTC+2).
      expiresAt: "2026-12-07T18:00:00.000Z",
    });
    // Chưa có câu trả lời thì chưa viết lại trạng thái.
    expect(await listStateDocVersions(env.DB)).toHaveLength(1);
  });

  it("không ai trả lời: giữ việc chưa xong và ý chính, phần còn lại vào kho, không gọi AI", async () => {
    await seed();
    const world = createWorld();
    await runSunday(world);

    await world.tick(MONDAY, "19:55");
    expect(await getLatestPendingQuestion(env.DB, "weekly_keep")).toMatchObject({ status: "open" });
    expect(await listStateDocVersions(env.DB)).toHaveLength(1);
    const aiCalls = world.ai.requests.length;
    const restCalls = world.rest.calls.length;

    await world.tick(MONDAY, "20:00");

    expect(world.ai.requests).toHaveLength(aiCalls);
    // Chỉ có thể là sửa bảng việc do sang ngày mới (đã đồng bộ lúc 19:55).
    expect(world.rest.calls).toHaveLength(restCalls);
    expect(await getLatestPendingQuestion(env.DB, "weekly_keep")).toMatchObject({
      status: "expired",
    });
    const state = (await getStateDoc(env.DB))!;
    expect(state.version).toBe(2);
    expect(state.content).toContain("đại số tuyến tính");
    expect(state.content).toContain("Ôn thi giữa kỳ");
    expect(state.content).not.toContain("Nộp báo cáo");

    const entries = await archived();
    expect(entries).toHaveLength(3);
    expect(entries.join("\n")).toContain("ma trận nghịch đảo");
    expect(entries.join("\n")).toContain("Nộp báo cáo thí nghiệm");
    expect(entries.join("\n")).toContain("Trạng thái phiên bản 1");
    expect(await searchArchive(env.DB, "ma tran")).toHaveLength(1);
    // Lưu trữ là chép: dữ liệu gốc còn nguyên.
    expect(await count("tasks")).toBe(2);
    expect(await count("checkins")).toBe(1);
    expect(await count("state_doc")).toBe(2);

    await world.tick(MONDAY, "20:05");
    expect(await listStateDocVersions(env.DB)).toHaveLength(2);
    expect(await archived()).toHaveLength(3);
  });

  it("có câu trả lời: viết lại trạng thái bằng Haiku, đúng một lần", async () => {
    await seed();
    const world = createWorld();
    await runSunday(world);

    world.at(MONDAY, "09:00");
    world.replies.push(() => textReply("- Giữ thói quen đọc buổi sáng"));
    await world.say(WEEKLY, "Giữ thói quen đọc sách buổi sáng nhé");

    expect(world.rest.sent(WEEKLY).at(-1)).toBe(WEEKLY_ANSWER_ACK);
    const rewrite = world.ai.requests.at(-1)!;
    expect(rewrite.model).toBe("claude-haiku-5-5");
    expect(promptText(rewrite)).toContain("Giữ thói quen đọc sách buổi sáng nhé");
    expect(promptText(rewrite)).toContain(SUMMARY);
    expect(await getStateDoc(env.DB)).toMatchObject({
      version: 2,
      content: "- Giữ thói quen đọc buổi sáng",
    });
    expect(await getLatestPendingQuestion(env.DB, "weekly_keep")).toMatchObject({
      status: "answered",
      answer: "Giữ thói quen đọc sách buổi sáng nhé",
    });
    expect(await archived()).toHaveLength(3);

    // Tin sau đó và các lượt cron sau không viết lại nữa.
    const aiCalls = world.ai.requests.length;
    await world.say(WEEKLY, "thêm nữa nè");
    await world.tick(MONDAY, "09:05");
    await world.tick(MONDAY, "20:00");
    expect(world.ai.requests).toHaveLength(aiCalls);
    expect(await listStateDocVersions(env.DB)).toHaveLength(2);
    expect(world.rest.sent(WEEKLY)).toHaveLength(3);
  });

  it("bỏ qua tin của người khác, tin quá hạn và tin gửi trước câu hỏi", async () => {
    await seed();
    const world = createWorld();
    await runSunday(world);

    world.at(MONDAY, "09:00");
    await world.say(WEEKLY, "Tuần sau cố lên nhé", { from: OWNER });
    await world.say(WEEKLY, "tin cũ gửi lại", { timestamp: "2026-12-06T10:00:00.000Z" });
    expect(await getLatestPendingQuestion(env.DB, "weekly_keep")).toMatchObject({ status: "open" });

    // Quá hạn nhưng cron chưa kịp đóng.
    world.at(MONDAY, "20:02");
    await world.say(WEEKLY, "Giữ môn đại số");
    expect(await getLatestPendingQuestion(env.DB, "weekly_keep")).toMatchObject({ status: "open" });
    expect(world.rest.sent(WEEKLY)).toHaveLength(2);
  });

  it("Claude lỗi: báo ngắn một lần, lượt sau thử lại", async () => {
    const world = createWorld();
    await world.tick(SUNDAY, "21:00");
    const failThrice = () =>
      world.replies.push(...Array.from({ length: 3 }, () => () => errorReply(529)));

    failThrice();
    await world.tick(SUNDAY, "21:30");
    failThrice();
    await world.tick(SUNDAY, "21:35");

    expect(world.rest.sent(WEEKLY)).toEqual([SUMMARY_FAILED_NOTICE]);
    expect(await getWeeklySummary(env.DB, "2026-11-30")).toBeNull();
    expect(await getLatestPendingQuestion(env.DB, "weekly_keep")).toBeNull();

    world.replies.push(() => textReply(SUMMARY));
    await world.tick(SUNDAY, "21:40");
    expect(world.rest.sent(WEEKLY)).toEqual([SUMMARY_FAILED_NOTICE, SUMMARY, askWhatToKeep()]);
    expect(await getLatestPendingQuestion(env.DB, "weekly_keep")).toMatchObject({ status: "open" });
  });

  it("gửi câu hỏi lỗi: lượt sau chỉ gửi câu hỏi, không viết tóm tắt lại", async () => {
    const world = createWorld();
    await world.tick(SUNDAY, "21:00");
    world.replies.push(() => textReply(SUMMARY));
    world.rest.fail("send", WEEKLY, 1);

    await world.tick(SUNDAY, "21:30");
    expect(world.rest.sent(WEEKLY)).toEqual([SUMMARY]);
    const aiCalls = world.ai.requests.length;

    await world.tick(SUNDAY, "21:35");
    expect(world.rest.sent(WEEKLY)).toEqual([SUMMARY, askWhatToKeep()]);
    expect(world.ai.requests).toHaveLength(aiCalls);
  });

  it("viết trạng thái lỗi giữa chừng: cron làm tiếp, không chép kho trùng", async () => {
    await seed();
    const world = createWorld();
    await runSunday(world);

    // D1 hỏng đúng ở bước ghi bản trạng thái mới.
    let broken = true;
    const realDb = world.env.DB;
    world.env.DB = new Proxy(realDb, {
      get(target, property) {
        if (property === "prepare") {
          return (sql: string) => {
            if (broken && sql.includes("INSERT INTO state_doc")) throw new Error("D1 lỗi giả");
            return target.prepare(sql);
          };
        }
        return Reflect.get(target, property, target);
      },
    });

    await world.tick(MONDAY, "20:00");
    expect(await listStateDocVersions(env.DB)).toHaveLength(1);

    broken = false;
    await world.tick(MONDAY, "20:05");
    await world.tick(MONDAY, "20:10");

    expect(await listStateDocVersions(env.DB)).toHaveLength(2);
    const entries = await archived();
    expect(entries.filter((e) => e.includes("ma trận nghịch đảo"))).toHaveLength(1);
    expect(entries.filter((e) => e.includes("Nộp báo cáo thí nghiệm"))).toHaveLength(1);
  });

  it("tuần sau không chép lại mục đã vào kho", async () => {
    await seed();
    const world = createWorld();
    await runSunday(world);
    await world.tick(MONDAY, "20:00");

    await world.tick("2026-12-13", "21:30");
    await world.tick("2026-12-14", "20:00");

    const entries = await archived();
    expect(entries.filter((e) => e.includes("ma trận nghịch đảo"))).toHaveLength(1);
    expect(entries.filter((e) => e.includes("Nộp báo cáo thí nghiệm"))).toHaveLength(1);
    expect(entries.filter((e) => e.startsWith("Trạng thái phiên bản"))).toHaveLength(2);
    expect(await listStateDocVersions(env.DB)).toHaveLength(3);
  });
});
