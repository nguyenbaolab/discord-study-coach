import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addCheckin, completeTask, createTask, listActivityDates, listCheckins } from "../src/db";

const db = () => env.DB;
const COACHEE = "111";
const OTHER = "222";

const checkin = (localDate: string, authorId = COACHEE, kind: "morning" | "evening" = "morning") =>
  addCheckin(db(), { localDate, kind, content: `check ${localDate}`, authorId });

describe("checkins", () => {
  it("returns the stored check-in", async () => {
    const now = new Date("2026-12-01T06:00:00.000Z");
    const saved = await addCheckin(
      db(),
      { localDate: "2026-12-01", kind: "free", content: "ổn", authorId: COACHEE },
      now,
    );
    expect(saved).toEqual({
      id: saved.id,
      localDate: "2026-12-01",
      kind: "free",
      content: "ổn",
      authorId: COACHEE,
      createdAt: now.toISOString(),
    });
  });

  it("lists an inclusive date range, oldest first, with filters", async () => {
    await checkin("2026-12-03");
    await checkin("2026-11-30");
    await checkin("2026-12-01", OTHER);
    await checkin("2026-12-01", COACHEE, "evening");
    await checkin("2026-12-04");

    const all = await listCheckins(db(), "2026-12-01", "2026-12-03");
    expect(all.map((c) => c.localDate)).toEqual(["2026-12-01", "2026-12-01", "2026-12-03"]);
    expect(await listCheckins(db(), "2026-12-01", "2026-12-03", { authorId: COACHEE })).toHaveLength(2);
    expect(await listCheckins(db(), "2026-12-01", "2026-12-03", { kind: "evening" })).toHaveLength(1);
  });

  it("rejects an invalid date or kind", async () => {
    await expect(checkin("2026-13-01")).rejects.toThrow(RangeError);
    await expect(
      addCheckin(db(), {
        localDate: "2026-12-01",
        kind: "noon" as "free",
        content: "x",
        authorId: COACHEE,
      }),
    ).rejects.toThrow(/CHECK/);
  });
});

describe("listActivityDates", () => {
  it("merges coachee check-ins and finished tasks without duplicates", async () => {
    await checkin("2026-12-01");
    await checkin("2026-12-01", COACHEE, "evening");
    await checkin("2026-12-02", OTHER);
    const first = await createTask(db(), { title: "a" });
    const second = await createTask(db(), { title: "b" });
    await createTask(db(), { title: "chưa xong", dueDate: "2026-12-05" });
    await completeTask(db(), first.id, { doneDate: "2026-12-01" });
    await completeTask(db(), second.id, { doneDate: "2026-11-29" });

    expect(await listActivityDates(db(), COACHEE)).toEqual(["2026-11-29", "2026-12-01"]);
    expect(await listActivityDates(db(), COACHEE, { from: "2026-11-30" })).toEqual(["2026-12-01"]);
    expect(await listActivityDates(db(), COACHEE, { to: "2026-11-30" })).toEqual(["2026-11-29"]);
  });

  it("is empty on a fresh database", async () => {
    expect(await listActivityDates(db(), COACHEE)).toEqual([]);
  });
});
