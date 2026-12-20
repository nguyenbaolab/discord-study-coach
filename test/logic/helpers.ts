import type { Checkin, StoredMessage, Task } from "../../src/db";
import { zonedToUtc } from "../../src/logic";

export function makeTask(id: number, fields: Partial<Task> = {}): Task {
  return {
    id,
    title: `Việc ${id}`,
    notes: null,
    dueDate: null,
    estimateMinutes: null,
    complexity: null,
    status: "open",
    createdAt: "2026-11-01T08:00:00.000Z",
    doneAt: null,
    doneDate: null,
    remindAt: null,
    remindSentAt: null,
    dueEveReminded: false,
    dueMorningReminded: false,
    overdueNudged: false,
    resetAt: null,
    ...fields,
  };
}

export function makeCheckin(id: number, localDate: string, fields: Partial<Checkin> = {}): Checkin {
  return {
    id,
    localDate,
    kind: "evening",
    content: `check-in ${id}`,
    authorId: "coachee",
    createdAt: `${localDate}T19:00:00.000Z`,
    ...fields,
  };
}

export function makeMessage(index: number, fields: Partial<StoredMessage> = {}): StoredMessage {
  return {
    id: String(1000 + index),
    channelId: "chat",
    authorId: "coachee",
    isBot: false,
    content: `tin số ${index}.`,
    createdAt: new Date(Date.UTC(2026, 10, 30, 10, index)).toISOString(),
    ...fields,
  };
}

/** Thời điểm theo giờ Helsinki: helsinki("2026-12-01", "08:00"). */
export function helsinki(date: string, time: string): Date {
  const [hour, minute] = time.split(":").map(Number);
  return zonedToUtc(date, hour!, minute!);
}
