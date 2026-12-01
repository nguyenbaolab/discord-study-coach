import { describe, expect, it } from "vitest";
import { computeStreak, truncate } from "../../src/discord";
import { localToUtc, parseDue, parseEstimate, parseTime } from "../../src/discord/parse";

// 2026-12-01 là thứ Ba.
const TODAY = "2026-12-01";

describe("parseDue", () => {
  it.each([
    ["2026-12-31", "2026-12-31"],
    ["2026-11-01", "2026-11-01"],
    ["hôm nay", "2026-12-01"],
    ["Mai", "2026-12-02"],
    ["ngày mai", "2026-12-02"],
    ["mốt", "2026-12-03"],
    ["ngày kia", "2026-12-03"],
    ["thứ 6", "2026-12-04"],
    ["Thứ Sáu", "2026-12-04"],
    ["thu6", "2026-12-04"],
    ["t6", "2026-12-04"],
    ["  thứ   tư ".normalize("NFD"), "2026-12-02"],
    ["thứ 3", "2026-12-08"],
    ["thứ hai", "2026-12-07"],
    ["thứ năm", "2026-12-03"],
    ["thứ bảy", "2026-12-05"],
    ["chủ nhật", "2026-12-06"],
    ["CN", "2026-12-06"],
  ])("%s → %s", (input, expected) => {
    expect(parseDue(input, TODAY)).toBe(expected);
  });

  it.each(["", "2026-02-30", "2026-13-01", "01/12", "thứ 8", "thứ 1", "tuần sau", "ba"])(
    "rejects %j",
    (input) => expect(parseDue(input, TODAY)).toBeNull(),
  );

  it("crosses month and year boundaries", () => {
    expect(parseDue("mai", "2026-12-31")).toBe("2027-01-01");
  });
});

describe("parseTime", () => {
  it("accepts HH:MM and short forms", () => {
    expect(parseTime("15:00")).toEqual({ hour: 15, minute: 0 });
    expect(parseTime(" 9:05 ")).toEqual({ hour: 9, minute: 5 });
    expect(parseTime("15h")).toEqual({ hour: 15, minute: 0 });
    expect(parseTime("15H30")).toEqual({ hour: 15, minute: 30 });
    expect(parseTime("00:00")).toEqual({ hour: 0, minute: 0 });
  });

  it.each(["24:00", "12:60", "15", "3pm", "15:5", "", "mai"])("rejects %j", (input) => {
    expect(parseTime(input)).toBeNull();
  });
});

describe("parseEstimate", () => {
  it.each([
    ["45", 45],
    ["30p", 30],
    ["30 phút", 30],
    ["90m", 90],
    ["2h", 120],
    ["2 giờ", 120],
    ["2 tiếng", 120],
    ["1h30", 90],
    ["1h30p", 90],
    ["1,5h", 90],
    ["0.5h", 30],
  ] as const)("%s → %i", (input, expected) => {
    expect(parseEstimate(input)).toBe(expected);
  });

  it.each(["0", "0h", "-5", "abc", "1h75", "1,5h30", "999999", "2 ngày", ""])(
    "rejects %j",
    (input) => expect(parseEstimate(input)).toBeNull(),
  );
});

describe("localToUtc", () => {
  const at = (date: string, hour: number, minute = 0) =>
    localToUtc(date, { hour, minute }, "Europe/Helsinki").toISOString();

  it("handles winter and summer offsets", () => {
    expect(at("2026-12-01", 15)).toBe("2026-12-01T13:00:00.000Z");
    expect(at("2026-07-01", 15)).toBe("2026-07-01T12:00:00.000Z");
    expect(at("2026-12-01", 0, 30)).toBe("2026-11-30T22:30:00.000Z");
  });

  it("handles DST transitions", () => {
    // 2027-03-28: 03:00 nhảy thành 04:00.
    expect(at("2027-03-28", 2, 30)).toBe("2027-03-28T00:30:00.000Z");
    expect(at("2027-03-28", 3, 30)).toBe("2027-03-28T01:30:00.000Z");
    expect(at("2027-03-28", 4, 30)).toBe("2027-03-28T01:30:00.000Z");
    // 2026-10-25: 04:00 lùi về 03:00, 03:30 xảy ra hai lần.
    expect(at("2026-10-25", 3, 30)).toBe("2026-10-25T00:30:00.000Z");
    expect(at("2026-10-25", 5)).toBe("2026-10-25T03:00:00.000Z");
  });
});

describe("computeStreak", () => {
  it("counts consecutive days ending today or yesterday", () => {
    const days = ["2026-11-27", "2026-11-29", "2026-11-30", "2026-12-01"];
    expect(computeStreak(days, TODAY)).toEqual({ days: 3, activeToday: true });
    expect(computeStreak(days.slice(0, 3), TODAY)).toEqual({ days: 2, activeToday: false });
    expect(computeStreak(["2026-11-29"], TODAY)).toEqual({ days: 0, activeToday: false });
    expect(computeStreak([], TODAY)).toEqual({ days: 0, activeToday: false });
  });
});

describe("truncate", () => {
  it("keeps short text and never splits a surrogate pair", () => {
    expect(truncate("a".repeat(2000))).toHaveLength(2000);
    expect(truncate("a".repeat(2001))).toBe(`${"a".repeat(1999)}…`);
    expect(truncate("ab😀cd", 4)).toBe("ab…");
  });
});
