import { describe, expect, it } from "vitest";
import {
  addDays,
  diffDays,
  isWeekend,
  localDateOf,
  startOfWeek,
  toLocalDateTime,
  weekdayOf,
  zonedToUtc,
} from "../../src/logic";

const iso = (date: string, hour: number, minute = 0) =>
  zonedToUtc(date, hour, minute).toISOString();

describe("toLocalDateTime", () => {
  it("converts winter (UTC+2) and summer (UTC+3) time", () => {
    expect(toLocalDateTime(new Date("2026-12-01T06:05:09Z"))).toEqual({
      date: "2026-12-01",
      hour: 8,
      minute: 5,
      second: 9,
      weekday: 2,
      minutesOfDay: 485,
    });
    expect(toLocalDateTime(new Date("2026-07-01T06:00:00Z")).hour).toBe(9);
  });

  it("rolls the date at Helsinki midnight, showing hour 0", () => {
    expect(toLocalDateTime(new Date("2026-12-01T21:59:59Z"))).toMatchObject({
      date: "2026-12-01",
      hour: 23,
    });
    expect(toLocalDateTime(new Date("2026-12-01T22:00:00Z"))).toMatchObject({
      date: "2026-12-02",
      hour: 0,
    });
    expect(localDateOf(new Date("2026-07-01T21:00:00Z"))).toBe("2026-07-02");
  });

  it("jumps 03:00 -> 04:00 at the end of March", () => {
    expect(toLocalDateTime(new Date("2026-03-29T00:59:00Z"))).toMatchObject({ hour: 2, minute: 59 });
    expect(toLocalDateTime(new Date("2026-03-29T01:00:00Z"))).toMatchObject({ hour: 4, minute: 0 });
  });

  it("repeats 03:00 at the end of October", () => {
    expect(toLocalDateTime(new Date("2026-10-25T00:30:00Z"))).toMatchObject({ hour: 3, minute: 30 });
    expect(toLocalDateTime(new Date("2026-10-25T01:30:00Z"))).toMatchObject({ hour: 3, minute: 30 });
    expect(toLocalDateTime(new Date("2026-10-25T02:00:00Z"))).toMatchObject({ hour: 4, minute: 0 });
  });
});

describe("zonedToUtc", () => {
  it("uses the offset of that day", () => {
    expect(iso("2026-12-01", 8)).toBe("2026-12-01T06:00:00.000Z");
    expect(iso("2026-07-01", 8)).toBe("2026-07-01T05:00:00.000Z");
  });

  it("switches offset across both DST changes", () => {
    expect(iso("2026-03-28", 21)).toBe("2026-03-28T19:00:00.000Z");
    expect(iso("2026-03-29", 21)).toBe("2026-03-29T18:00:00.000Z");
    expect(iso("2026-10-24", 21)).toBe("2026-10-24T18:00:00.000Z");
    expect(iso("2026-10-25", 21)).toBe("2026-10-25T19:00:00.000Z");
  });

  it("handles the hours next to the spring gap and pushes missing times forward", () => {
    expect(iso("2026-03-29", 2, 59)).toBe("2026-03-29T00:59:00.000Z");
    expect(iso("2026-03-29", 4)).toBe("2026-03-29T01:00:00.000Z");
    // 03:30 không tồn tại -> 04:30
    expect(iso("2026-03-29", 3, 30)).toBe("2026-03-29T01:30:00.000Z");
  });

  it("picks the first occurrence of a repeated autumn time", () => {
    expect(iso("2026-10-25", 3, 30)).toBe("2026-10-25T00:30:00.000Z");
    expect(iso("2026-10-25", 4)).toBe("2026-10-25T02:00:00.000Z");
  });

  it("round-trips every hour around both changes", () => {
    for (const start of ["2027-03-27", "2027-10-30"]) {
      for (let day = 0; day < 3; day++) {
        const date = addDays(start, day);
        for (let hour = 0; hour < 24; hour++) {
          if (date === "2027-03-28" && hour === 3) continue;
          expect(toLocalDateTime(zonedToUtc(date, hour))).toMatchObject({ date, hour, minute: 0 });
        }
      }
    }
  });

  it("supports other zones and rejects bad input", () => {
    expect(zonedToUtc("2026-12-01", 8, 0, "Asia/Ho_Chi_Minh").toISOString()).toBe(
      "2026-12-01T01:00:00.000Z",
    );
    expect(() => zonedToUtc("2026-02-30", 8)).toThrow(RangeError);
    expect(() => zonedToUtc("2026-12-01", 24)).toThrow(RangeError);
    expect(() => zonedToUtc("2026-12-01", 8, 60)).toThrow(RangeError);
  });
});

describe("calendar helpers", () => {
  it("adds and diffs days across months, years and DST", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(diffDays("2026-10-24", "2026-10-26")).toBe(2);
    expect(diffDays("2026-12-02", "2026-12-01")).toBe(-1);
  });

  it("knows weekdays and Monday week start", () => {
    expect(weekdayOf("2026-11-30")).toBe(1);
    expect(weekdayOf("2026-12-06")).toBe(7);
    expect(startOfWeek("2026-11-30")).toBe("2026-11-30");
    expect(startOfWeek("2026-12-06")).toBe("2026-11-30");
    expect(startOfWeek("2027-01-01")).toBe("2026-12-28");
    expect(isWeekend("2026-12-04")).toBe(false);
    expect(isWeekend("2026-12-05")).toBe(true);
    expect(isWeekend("2026-12-06")).toBe(true);
  });
});
