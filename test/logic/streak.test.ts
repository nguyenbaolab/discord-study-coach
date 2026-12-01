import { describe, expect, it } from "vitest";
import { computeStreak } from "../../src/logic";
import { helsinki } from "./helpers";

// Thứ Năm 03/12/2026.
const now = helsinki("2026-12-03", "12:00");

describe("computeStreak", () => {
  it("is all zero without activity", () => {
    expect(computeStreak([], now)).toEqual({
      current: 0,
      longest: 0,
      activeDaysThisWeek: 0,
      activeToday: false,
    });
  });

  it("counts consecutive days including today", () => {
    expect(computeStreak(["2026-12-03", "2026-12-01", "2026-12-02"], now)).toEqual({
      current: 3,
      longest: 3,
      activeDaysThisWeek: 3,
      activeToday: true,
    });
  });

  it("keeps the streak through yesterday while today has no activity yet", () => {
    expect(computeStreak(["2026-12-01", "2026-12-02"], now)).toMatchObject({
      current: 2,
      activeToday: false,
    });
  });

  it("restarts after a missed day but remembers the longest run", () => {
    const dates = ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-12-01"];
    expect(computeStreak(dates, now)).toMatchObject({ current: 0, longest: 4 });
    expect(computeStreak([...dates, "2026-12-03"], now)).toMatchObject({ current: 1, longest: 4 });
  });

  it("ignores duplicates and future dates, and rejects bad dates", () => {
    const dates = ["2026-12-02", "2026-12-02", "2026-12-04", "2026-12-05"];
    expect(computeStreak(dates, now)).toEqual({
      current: 1,
      longest: 1,
      activeDaysThisWeek: 1,
      activeToday: false,
    });
    expect(() => computeStreak(["hôm qua"], now)).toThrow(RangeError);
  });

  it("changes day at Helsinki midnight, not UTC midnight", () => {
    const before = new Date("2026-12-01T21:59:00Z"); // 23:59 ngày 01
    const after = new Date("2026-12-01T22:01:00Z"); // 00:01 ngày 02
    expect(computeStreak(["2026-11-30"], before)).toMatchObject({ current: 1 });
    expect(computeStreak(["2026-11-30"], after)).toMatchObject({ current: 0, longest: 1 });
    expect(computeStreak(["2026-12-01"], before)).toMatchObject({ current: 1, activeToday: true });
    expect(computeStreak(["2026-12-01"], after)).toMatchObject({ current: 1, activeToday: false });
  });

  it("resets the weekly count on Monday but not the streak", () => {
    const dates = ["2026-12-05", "2026-12-06"];
    expect(computeStreak(dates, helsinki("2026-12-06", "23:59"))).toMatchObject({
      current: 2,
      activeDaysThisWeek: 2,
    });
    expect(computeStreak(dates, helsinki("2026-12-07", "00:01"))).toMatchObject({
      current: 2,
      activeDaysThisWeek: 0,
    });
  });

  it.each([
    ["spring", ["2026-03-28", "2026-03-29", "2026-03-30"], "2026-03-30"],
    ["autumn", ["2026-10-24", "2026-10-25", "2026-10-26"], "2026-10-26"],
  ])("stays unbroken across the %s DST change", (_name, dates, today) => {
    expect(computeStreak(dates, helsinki(today, "00:30"))).toMatchObject({ current: 3 });
  });
});
