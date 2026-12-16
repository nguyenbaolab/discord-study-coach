import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { claimJob, releaseJob } from "../../src/db";
import {
  WEEKDAY_MORNING_CHECKIN,
  WEEKEND_MORNING_CHECKIN,
  addDays,
  buildSchedule,
  dueJobs,
  isLunchQuiet,
  scheduledClock,
  toLocalDateTime,
} from "../../src/logic";
import type { DueJob } from "../../src/logic";
import { helsinki } from "./helpers";

const keysAt = (date: string, time: string) => dueJobs(helsinki(date, time)).map((j) => j.key);

// Cron 5 phút từ đầu `monday` (giờ Helsinki) trong 7 ngày, chống trùng bằng ranKeys.
function runWeek(monday: string, skip: (at: Date) => boolean = () => false): DueJob[] {
  const ran = new Map<string, DueJob>();
  const end = helsinki(addDays(monday, 7), "00:00").getTime();
  for (let t = helsinki(monday, "00:00").getTime(); t < end; t += 5 * 60_000) {
    const at = new Date(t);
    if (skip(at)) continue;
    for (const job of dueJobs(at, { ranKeys: ran.keys() })) ran.set(job.key, job);
  }
  return [...ran.values()];
}

function expectedKeys(monday: string): string[] {
  const keys: string[] = [];
  for (let day = 0; day < 7; day++) {
    const date = addDays(monday, day);
    keys.push(
      `checkin-morning:${date}:09:00`,
      `progress:${date}:12:00`,
      `progress:${date}:15:00`,
      `progress:${date}:18:00`,
      `checkin-evening:${date}`,
    );
  }
  keys.push(`weekly-summary:${addDays(monday, 6)}`);
  return keys;
}

describe("dueJobs", () => {
  it("returns the weekday morning job with all details", () => {
    expect(dueJobs(new Date("2026-12-01T07:07:30Z"))).toEqual([
      {
        kind: "checkin-morning",
        key: "checkin-morning:2026-12-01:09:00",
        localDate: "2026-12-01",
        weekStart: "2026-11-30",
        slot: "09:00",
        scheduledAt: "2026-12-01T07:00:00.000Z",
        lateMinutes: 7,
      },
    ]);
    expect(keysAt("2026-12-01", "21:00")).toEqual(["checkin-evening:2026-12-01"]);
  });

  it("runs late within a 60 minute window but never before or after it", () => {
    const at = (iso: string) => dueJobs(new Date(iso)).length;
    expect(at("2026-12-01T06:59:59.999Z")).toBe(0);
    expect(at("2026-12-01T07:00:00.000Z")).toBe(1);
    expect(at("2026-12-01T08:00:00.000Z")).toBe(1);
    expect(at("2026-12-01T08:00:00.001Z")).toBe(0);
    expect(keysAt("2026-12-01", "22:00")).toEqual(["checkin-evening:2026-12-01"]);
    expect(keysAt("2026-12-01", "22:05")).toEqual([]);
    expect(keysAt("2026-12-01", "14:00")).toEqual([]);
    // Không chạy bù lượt hôm trước.
    expect(keysAt("2026-12-02", "00:00")).toEqual([]);
  });

  it("locks the day at 09:00 on Saturday and Sunday", () => {
    expect(keysAt("2026-12-05", "09:00")).toEqual(["checkin-morning:2026-12-05:09:00"]);
    expect(keysAt("2026-12-06", "09:00")).toEqual(["checkin-morning:2026-12-06:09:00"]);
    expect(keysAt("2026-12-05", "08:55")).toEqual([]);
    expect(keysAt("2026-12-05", "21:00")).toEqual(["checkin-evening:2026-12-05"]);
    expect(keysAt("2026-12-05", "21:30")).toEqual(["checkin-evening:2026-12-05"]);
  });

  it("moves only the weekend job when the weekend time changes", () => {
    expect(WEEKEND_MORNING_CHECKIN).toBe("09:00");
    expect(WEEKDAY_MORNING_CHECKIN).toBe("09:00");
    const schedule = buildSchedule({ weekend: "10:30" });
    const at = (date: string, time: string) =>
      dueJobs(helsinki(date, time), {}, undefined, schedule).map((job) => job.key);
    for (const date of ["2026-12-05", "2026-12-06"]) {
      expect(at(date, "09:00")).toEqual([]);
      expect(at(date, "10:30")).toEqual([`checkin-morning:${date}:10:30`]);
    }
    expect(at("2026-12-04", "09:00")).toEqual(["checkin-morning:2026-12-04:09:00"]);
    expect(at("2026-12-04", "10:30")).toEqual([]);
  });

  it("rejects schedule times that are malformed or too close to midnight", () => {
    for (const weekend of ["8:00", "24:00", "23:00", "08h00"]) {
      expect(() => buildSchedule({ weekend })).toThrow(RangeError);
    }
  });

  it("sends the weekly summary on Sunday 21:30, after the evening check-in", () => {
    expect(keysAt("2026-12-06", "21:25")).toEqual(["checkin-evening:2026-12-06"]);
    const both = dueJobs(helsinki("2026-12-06", "21:30"));
    expect(both.map((j) => j.key)).toEqual([
      "checkin-evening:2026-12-06",
      "weekly-summary:2026-12-06",
    ]);
    expect(both[1]!.weekStart).toBe("2026-11-30");
    expect(keysAt("2026-12-06", "22:05")).toEqual(["weekly-summary:2026-12-06"]);
    expect(keysAt("2026-12-06", "22:35")).toEqual([]);
  });

  it("filters out keys that already ran", () => {
    const now = helsinki("2026-12-06", "21:35");
    const ranKeys = ["checkin-evening:2026-12-06"];
    expect(dueJobs(now, { ranKeys }).map((j) => j.kind)).toEqual(["weekly-summary"]);
    expect(dueJobs(now, { ranKeys: [...ranKeys, "weekly-summary:2026-12-06"] })).toEqual([]);
  });

  it.each([
    ["a normal week", "2026-11-30"],
    ["the spring DST week", "2026-03-23"],
    ["the autumn DST week", "2026-10-19"],
    ["the week after the autumn change", "2026-10-26"],
  ])("fires every job exactly once at the right local time in %s", (_name, monday) => {
    const jobs = runWeek(monday);
    expect(jobs.map((j) => j.key)).toEqual(expectedKeys(monday));
    for (const job of jobs) {
      const local = toLocalDateTime(new Date(job.scheduledAt));
      const expected =
        job.kind === "checkin-morning"
          ? 540
          : job.kind === "checkin-evening"
            ? 1260
            : job.kind === "weekly-summary"
              ? 1290
              : job.slot === "12:00"
                ? 720
                : job.slot === "15:00"
                  ? 900
                  : 1080;
      expect(local.minutesOfDay).toBe(expected);
      expect(local.date).toBe(job.localDate);
      expect(job.lateMinutes).toBe(0);
    }
    const sunday = addDays(monday, 6);
    const noon = jobs.find((job) => job.key === `progress:${sunday}:12:00`);
    expect(toLocalDateTime(new Date(noon!.scheduledAt)).minutesOfDay).toBe(720);
  });

  it("retries the noon question for 14 minutes and stays quiet after that", () => {
    expect(keysAt("2026-12-01", "11:55")).toEqual([]);
    expect(keysAt("2026-12-01", "12:00")).toEqual(["progress:2026-12-01:12:00"]);
    expect(keysAt("2026-12-01", "12:10")).toEqual(["progress:2026-12-01:12:00"]);
    expect(keysAt("2026-12-01", "12:14")).toEqual(["progress:2026-12-01:12:00"]);
    expect(keysAt("2026-12-01", "12:15")).toEqual([]);
    expect(keysAt("2026-12-01", "13:30")).toEqual([]);
    expect(keysAt("2026-12-01", "14:00")).toEqual([]);
    expect(isLunchQuiet(helsinki("2026-12-01", "12:00"))).toBe(true);
    expect(isLunchQuiet(helsinki("2026-12-01", "13:59"))).toBe(true);
    expect(isLunchQuiet(helsinki("2026-12-01", "14:00"))).toBe(false);
    expect(isLunchQuiet(helsinki("2026-03-29", "12:00"))).toBe(true);
    expect(isLunchQuiet(helsinki("2026-10-25", "13:00"))).toBe(true);

    const missedNoon = runWeek("2026-11-30", (at) => {
      const local = toLocalDateTime(at);
      return local.hour === 12 && local.minute < 15;
    });
    expect(missedNoon.some((job) => job.slot === "12:00")).toBe(false);
    expect(missedNoon.some((job) => job.kind === "checkin-morning")).toBe(true);

    const retried = runWeek("2026-11-30", (at) => {
      const local = toLocalDateTime(at);
      return local.hour === 12 && local.minute === 0;
    });
    const noon = retried.find((job) => job.slot === "12:00" && job.localDate === "2026-11-30");
    expect(noon?.lateMinutes).toBe(5);
  });

  it("keeps a slightly late cron on its scheduled minute", () => {
    const slot = helsinki("2026-12-01", "12:00").getTime();
    const late = new Date(slot + 10 * 60_000);
    expect(scheduledClock(slot, late).toISOString()).toBe(new Date(slot).toISOString());
    const deep = new Date(slot + 20 * 60_000);
    expect(scheduledClock(slot, deep)).toBe(deep);
  });

  it("recovers from short cron outages and drops jobs after long ones", () => {
    const between = (at: Date, from: string, to: string) => {
      const local = toLocalDateTime(at);
      const time = `${String(local.hour).padStart(2, "0")}:${String(local.minute).padStart(2, "0")}`;
      return time >= from && time < to;
    };
    const short = runWeek("2026-11-30", (at) => between(at, "08:50", "09:50"));
    expect(short.map((j) => j.key)).toEqual(expectedKeys("2026-11-30"));
    expect(short[0]!.lateMinutes).toBe(50);

    const long = runWeek("2026-11-30", (at) => between(at, "08:50", "10:30"));
    expect(long.some((j) => j.kind === "checkin-morning")).toBe(false);
  });

  it("is deduplicated by claimJob across repeated cron runs", async () => {
    const sent: string[] = [];
    for (const time of ["21:00", "21:05", "21:30", "21:35", "22:00"]) {
      const now = helsinki("2026-12-06", time);
      for (const job of dueJobs(now)) {
        if (await claimJob(env.DB, job.key, now)) sent.push(job.key);
      }
    }
    expect(sent).toEqual(["checkin-evening:2026-12-06", "weekly-summary:2026-12-06"]);

    // Gửi lỗi thì trả quyền, lượt sau trong cửa sổ gửi lại được.
    await releaseJob(env.DB, "weekly-summary:2026-12-06");
    const [job] = dueJobs(helsinki("2026-12-06", "22:10"));
    expect(await claimJob(env.DB, job!.key)).toBe(true);
  });
});
