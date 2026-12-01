import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  claimJob,
  deleteSetting,
  getRecentMessages,
  getSetting,
  getStateDoc,
  listStateDocVersions,
  releaseJob,
  saveMessage,
  saveStateDoc,
  setSetting,
} from "../src/db";

const db = () => env.DB;

const message = (id: string, createdAt: string, channelId = "chat") => ({
  id,
  channelId,
  authorId: "111",
  isBot: false,
  content: `tin ${id}`,
  createdAt,
});

describe("messages", () => {
  it("saves once per Discord id and parses Discord timestamps", async () => {
    const input = message("1000", "2026-12-01T12:00:00.123000+02:00");
    expect(await saveMessage(db(), input)).toBe(true);
    expect(await saveMessage(db(), { ...input, content: "khác" })).toBe(false);
    expect(await getRecentMessages(db())).toEqual([
      { ...input, createdAt: "2026-12-01T10:00:00.123Z" },
    ]);
  });

  it("returns the latest 20 in chronological order", async () => {
    for (let i = 25; i >= 1; i--) {
      const minute = String(i).padStart(2, "0");
      await saveMessage(db(), message(String(i), `2026-12-01T10:${minute}:00Z`));
    }
    const recent = await getRecentMessages(db());
    expect(recent.map((m) => Number(m.id))).toEqual(Array.from({ length: 20 }, (_, i) => i + 6));
    expect((await getRecentMessages(db(), { limit: 2 })).map((m) => m.id)).toEqual(["24", "25"]);
  });

  it("orders same-time messages by snowflake and filters by channel", async () => {
    const at = "2026-12-01T10:00:00Z";
    await saveMessage(db(), message("10", at));
    await saveMessage(db(), message("9", at));
    await saveMessage(db(), { ...message("11", at, "checkin"), isBot: true });
    expect((await getRecentMessages(db())).map((m) => m.id)).toEqual(["9", "10", "11"]);
    const checkin = await getRecentMessages(db(), { channelId: "checkin" });
    expect(checkin).toMatchObject([{ id: "11", isBot: true }]);
  });

  it("rejects a non-positive limit", async () => {
    await expect(getRecentMessages(db(), { limit: 0 })).rejects.toThrow(RangeError);
  });
});

describe("state_doc", () => {
  it("returns null before the first save", async () => {
    expect(await getStateDoc(db())).toBeNull();
    expect(await listStateDocVersions(db())).toEqual([]);
  });

  it("keeps history and returns the latest as current", async () => {
    const first = await saveStateDoc(db(), "tập trung: thi toán");
    const second = await saveStateDoc(db(), "tập trung: đồ án");
    expect(second.version).toBeGreaterThan(first.version);
    expect(await getStateDoc(db())).toEqual(second);
    expect(await listStateDocVersions(db())).toEqual([second, first]);
    expect(await listStateDocVersions(db(), 1)).toEqual([second]);
  });
});

describe("settings", () => {
  it("gets, overwrites and deletes a value", async () => {
    expect(await getSetting(db(), "board_message_id")).toBeNull();
    await setSetting(db(), "board_message_id", "1");
    await setSetting(db(), "board_message_id", "2");
    expect(await getSetting(db(), "board_message_id")).toBe("2");
    await deleteSetting(db(), "board_message_id");
    expect(await getSetting(db(), "board_message_id")).toBeNull();
  });
});

describe("claimJob", () => {
  it("is true only the first time per key", async () => {
    expect(await claimJob(db(), "checkin:morning:2026-12-01")).toBe(true);
    expect(await claimJob(db(), "checkin:morning:2026-12-01")).toBe(false);
    expect(await claimJob(db(), "checkin:evening:2026-12-01")).toBe(true);
  });

  it("lets only one of several concurrent claims win", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => claimJob(db(), "weekly")));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("can be claimed again after release", async () => {
    await claimJob(db(), "weekly");
    await releaseJob(db(), "weekly");
    expect(await claimJob(db(), "weekly")).toBe(true);
  });
});
