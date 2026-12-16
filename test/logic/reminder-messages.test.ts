import { describe, expect, it } from "vitest";
import {
  REMINDER_TEMPLATES,
  addDays,
  pickReminderTemplate,
  renderReminderMessages,
} from "../../src/logic";
import type { Reminder, ReminderKind } from "../../src/logic";
import { helsinki, makeTask } from "./helpers";

const now = helsinki("2026-12-01", "21:00");
const KINDS: ReminderKind[] = ["custom", "dueMorning", "dueEve", "overdue"];

const reminder = (id: number, kind: ReminderKind, title = `Việc ${id}`): Reminder => ({
  kind,
  task: makeTask(id, { title, dueDate: "2026-11-30" }),
});

describe("reminder templates", () => {
  it.each(KINDS)("has several direct variants for %s", (kind) => {
    const variants = REMINDER_TEMPLATES[kind];
    expect(variants.length).toBeGreaterThanOrEqual(3);
    expect(new Set(variants).size).toBe(variants.length);
    for (const text of variants) {
      expect(text).not.toMatch(/trễ|quên|chưa làm|phải|lại không|thất bại/i);
      expect(text).not.toMatch(/không sao|nghỉ|hết sức|nhẹ nhàng|từ từ|giỏi/i);
    }
  });

  it("picks deterministically by task id and date, reaching every variant", () => {
    expect(pickReminderTemplate("dueEve", 7, "2026-12-01")).toBe(
      pickReminderTemplate("dueEve", 7, "2026-12-01"),
    );
    for (const kind of KINDS) {
      const byDate = new Set(
        Array.from({ length: 60 }, (_, i) => pickReminderTemplate(kind, 1, addDays("2026-12-01", i))),
      );
      const byId = new Set(
        Array.from({ length: 60 }, (_, i) => pickReminderTemplate(kind, i, "2026-12-01")),
      );
      expect(byDate.size).toBe(REMINDER_TEMPLATES[kind].length);
      expect(byId.size).toBe(REMINDER_TEMPLATES[kind].length);
    }
  });
});

describe("renderReminderMessages", () => {
  it("returns nothing when there is nothing to send", () => {
    expect(renderReminderMessages([], now)).toEqual([]);
  });

  it("renders one task", () => {
    const [message] = renderReminderMessages([reminder(3, "overdue", "Nộp\nbài")], now);
    const lead = pickReminderTemplate("overdue", 3, "2026-12-01");
    expect(message).toBe(`${lead}\n• #3 Nộp bài — hạn T2 30/11`);
  });

  it("merges several kinds into a single message, grouped", () => {
    const input = [
      reminder(5, "overdue"),
      reminder(2, "dueEve"),
      reminder(1, "dueEve"),
      reminder(9, "custom"),
    ];
    const messages = renderReminderMessages(input, now);
    expect(messages).toHaveLength(1);
    const blocks = messages[0]!.split("\n\n");
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toContain(pickReminderTemplate("custom", 9, "2026-12-01"));
    expect(blocks[1]).toBe(
      `${pickReminderTemplate("dueEve", 1, "2026-12-01")}\n• #2 Việc 2\n• #1 Việc 1`,
    );
    expect(blocks[2]).toContain("• #5 Việc 5");
    expect(renderReminderMessages(input, now)).toEqual(messages);
  });

  it("splits only when too long and never drops a task", () => {
    const input = Array.from({ length: 60 }, (_, i) =>
      reminder(i + 1, i < 30 ? "dueEve" : "overdue", "dài ".repeat(80)),
    );
    const messages = renderReminderMessages(input, now);
    expect(messages.length).toBeGreaterThan(1);
    for (const message of messages) {
      expect(message.length).toBeLessThanOrEqual(2000);
      expect(message.startsWith("•")).toBe(false);
    }
    const ids = [...messages.join("\n").matchAll(/^• #(\d+) /gm)].map((m) => Number(m[1]));
    expect(ids).toEqual(input.map((r) => r.task.id));
  });
});
