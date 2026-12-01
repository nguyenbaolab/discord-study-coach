import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKOFF_MAX_MS,
  MAX_RESUME_ATTEMPTS,
  type Session,
  STABLE_CONNECTION_MS,
  WATCHDOG_INTERVAL_MS,
} from "../../src/gateway/policy";
import { INTENTS } from "../../src/gateway/protocol";
import { Harness, INTERVAL, TOKEN, userMessage } from "./harness";

beforeEach(() => {
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("vòng đời đầy đủ", () => {
  it("hello → identify → ready → dispatch → reconnect → resume", async () => {
    const h = await Harness.create();
    await h.connection.ensure();
    const first = h.socket;
    expect(first.url).toBe("https://gateway.example.test/?v=10&encoding=json");
    expect(first.sent).toEqual([]);
    expect(h.connection.status().phase).toBe("awaiting_hello");

    first.hello();
    expect(first.sent).toEqual([
      { op: 2, d: expect.objectContaining({ token: TOKEN, intents: INTENTS }) },
    ]);
    expect(h.connection.status().connected).toBe(false);

    first.ready(1);
    expect(h.connection.status()).toMatchObject({ connected: true, seq: 1, reconnectCount: 0 });

    first.dispatch("MESSAGE_CREATE", 2, userMessage());
    expect(h.messages).toEqual([userMessage()]);
    expect(h.stored<Session>("session")).toEqual({
      sessionId: "session-1",
      resumeUrl: "wss://resume.example.test",
      seq: 2,
    });

    first.receive({ op: 7, d: null });
    expect(first.closedWith).toBe(4000);
    expect(h.connection.status()).toMatchObject({ connected: false, reconnectCount: 1 });
    expect(h.alarm).toBe(h.time); // nối lại ngay

    await h.fireAlarm();
    const second = h.socket;
    expect(second).not.toBe(first);
    expect(second.url).toBe("https://resume.example.test/?v=10&encoding=json");
    second.hello();
    expect(second.sent).toEqual([
      { op: 6, d: { token: TOKEN, session_id: "session-1", seq: 2 } },
    ]);

    // Tin được phát lại trước RESUMED vẫn phải chuyển cho handler.
    second.dispatch("MESSAGE_CREATE", 3, userMessage({ id: "m2" }));
    second.dispatch("RESUMED", 4);
    expect(h.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(h.connection.status()).toMatchObject({ connected: true, seq: 4, reconnectCount: 1 });
    expect(h.infoCalls).toBe(1);
  });

  it("bỏ tin của bot và tin ngoài guild nhưng vẫn cập nhật seq", async () => {
    const h = await Harness.create();
    const socket = await h.connectReady();
    socket.dispatch(
      "MESSAGE_CREATE",
      2,
      userMessage({ author: { id: "b", username: "bot", bot: true } }),
    );
    socket.dispatch("MESSAGE_CREATE", 3, userMessage({ guild_id: "guild-khác" }));
    socket.dispatch("MESSAGE_CREATE", 4, userMessage({ guild_id: undefined }));
    socket.dispatch("TYPING_START", 5);
    expect(h.messages).toEqual([]);
    expect(h.connection.status().seq).toBe(5);
  });

  it("lỗi đồng bộ của onMessage không làm rớt kết nối", async () => {
    const h = await Harness.create();
    const socket = await h.connectReady();
    h.onMessage = () => {
      throw new Error("hỏng");
    };
    socket.dispatch("MESSAGE_CREATE", 2, userMessage());
    expect(h.connection.status().connected).toBe(true);
    expect(socket.closedWith).toBeNull();
  });

  it("bỏ qua frame rác", async () => {
    const h = await Harness.create();
    const socket = await h.connectReady();
    socket.listeners?.onMessage("không phải json");
    socket.listeners?.onMessage(new ArrayBuffer(4));
    expect(h.connection.status().connected).toBe(true);
  });
});

describe("ensure", () => {
  it("gọi đồng thời và gọi lặp chỉ mở một socket", async () => {
    const h = await Harness.create();
    await Promise.all([h.connection.ensure(), h.connection.ensure(), h.connection.onAlarm()]);
    h.socket.hello();
    h.socket.ready();
    await h.connection.ensure();
    expect(h.sockets).toHaveLength(1);
    expect(h.infoCalls).toBe(1);
    expect(h.alarm).toBe(h.time + WATCHDOG_INTERVAL_MS);
  });

  it("không vượt qua backoff đang chờ, trừ khi force", async () => {
    const h = await Harness.create((x) => {
      x.openError = new Error("mạng hỏng");
    });
    await h.connection.ensure();
    const retryAt = h.alarm;
    expect(retryAt).toBe(h.time + 750);
    await h.connection.ensure();
    expect(h.infoCalls).toBe(1);
    expect(h.alarm).toBe(retryAt);

    h.openError = null;
    await h.connection.ensure({ force: true });
    expect(h.sockets).toHaveLength(1);
  });
});

describe("heartbeat", () => {
  it("jitter lần đầu rồi gửi đều, kèm seq, và ghi giờ ACK", async () => {
    const h = await Harness.create();
    const socket = await h.connectReady();
    h.advance(INTERVAL / 2 - 1);
    expect(socket.ops()).toEqual([2]);
    h.advance(1);
    expect(socket.sent.at(-1)).toEqual({ op: 1, d: 1 });
    expect(h.connection.status().lastHeartbeatAck).toBeNull();
    socket.ack();
    expect(h.connection.status().lastHeartbeatAck).toBe(h.time);

    h.advance(INTERVAL);
    expect(socket.ops()).toEqual([2, 1, 1]);
    expect(h.connection.status().connected).toBe(true);
  });

  it("mất ACK thì đóng (không dùng 1000) và RESUME", async () => {
    const h = await Harness.create();
    const first = await h.connectReady();
    h.advance(INTERVAL / 2);
    h.advance(INTERVAL); // không có ACK
    expect(first.closedWith).toBe(4000);
    expect(h.timerCount).toBe(0);
    expect(h.connection.status().connected).toBe(false);

    await h.fireAlarm();
    h.socket.hello();
    expect(h.socket.ops()).toEqual([6]);
  });

  it("trả lời ngay khi server đòi heartbeat", async () => {
    const h = await Harness.create();
    const socket = await h.connectReady();
    socket.receive({ op: 1, d: null });
    expect(socket.sent.at(-1)).toEqual({ op: 1, d: 1 });
  });

  it("gửi thất bại thì nối lại", async () => {
    const h = await Harness.create();
    const socket = await h.connectReady();
    socket.failSend = true;
    h.advance(INTERVAL);
    expect(h.connection.status().connected).toBe(false);
    expect(h.timerCount).toBe(0);
    expect(h.alarm).not.toBeNull();
  });
});

describe("invalid session", () => {
  it("resumable: giữ phiên, chờ 1–5 giây rồi RESUME", async () => {
    const h = await Harness.create();
    const first = await h.connectReady();
    first.receive({ op: 9, d: true });
    expect(first.closedWith).toBe(4000);
    expect(h.alarm).toBe(h.time + 3_000);
    await h.fireAlarm();
    h.socket.hello();
    expect(h.socket.ops()).toEqual([6]);
  });

  it("không resumable: bỏ phiên và IDENTIFY qua URL mới", async () => {
    const h = await Harness.create();
    const first = await h.connectReady();
    first.receive({ op: 9, d: false });
    expect(first.closedWith).toBe(1000);
    expect(h.stored<Session>("session").sessionId).toBeNull();
    expect(h.connection.status().seq).toBeNull();
    await h.fireAlarm();
    expect(h.infoCalls).toBe(2);
    expect(h.socket.url).toContain("gateway.example.test");
    h.socket.hello();
    expect(h.socket.ops()).toEqual([2]);
  });
});

describe("mã đóng", () => {
  it.each([1000, 1001, 1006, 4000, 4008])("%i: RESUME", async (code) => {
    const h = await Harness.create();
    (await h.connectReady()).serverClose(code);
    await h.fireAlarm();
    h.socket.hello();
    expect(h.socket.ops()).toEqual([6]);
  });

  it.each([4003, 4007, 4009])("%i: IDENTIFY lại", async (code) => {
    const h = await Harness.create();
    (await h.connectReady()).serverClose(code);
    await h.fireAlarm();
    h.socket.hello();
    expect(h.socket.ops()).toEqual([2]);
  });

  it.each([4004, 4010, 4011, 4012, 4013, 4014])("%i: dừng hẳn và ghi log", async (code) => {
    const h = await Harness.create();
    const socket = await h.connectReady();
    // Giữ tham chiếu spy: đọc lại `console.error` trong workerd trả về hàm bound.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    socket.serverClose(code);
    expect(h.connection.status()).toMatchObject({
      connected: false,
      phase: "halted",
      halted: { code },
      nextAttemptAt: null,
    });
    expect(h.alarm).toBeNull();
    expect(h.timerCount).toBe(0);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(`Mã ${code}`));

    // Cron, alarm và việc nạp lại object đều không được nối lại.
    h.advance(24 * 3_600_000);
    await h.connection.ensure();
    await h.connection.onAlarm();
    await h.restart();
    await h.connection.ensure();
    expect(h.sockets).toHaveLength(1);
    expect(h.connection.status().phase).toBe("halted");
    expect(h.alarm).toBeNull();
  });

  it("đổi token thì thoát trạng thái dừng", async () => {
    const h = await Harness.create();
    (await h.connectReady()).serverClose(4004);
    h.token = "token-mới";
    await h.restart();
    await h.connection.ensure();
    expect(h.sockets).toHaveLength(2);
    h.socket.hello();
    expect(h.socket.sent[0]).toMatchObject({ op: 2, d: { token: "token-mới" } });
  });

  it("force thoát trạng thái dừng", async () => {
    const h = await Harness.create();
    (await h.connectReady()).serverClose(4014);
    await h.connection.ensure({ force: true });
    expect(h.sockets).toHaveLength(2);
    expect(h.connection.status().halted).toBeNull();
  });

  it("không lưu token vào storage", async () => {
    const h = await Harness.create();
    (await h.connectReady()).serverClose(4004);
    expect(JSON.stringify([...h.data])).not.toContain(TOKEN);
  });

  it("sự kiện từ socket cũ bị lờ đi", async () => {
    const h = await Harness.create();
    const first = await h.connectReady();
    first.receive({ op: 7 });
    await h.fireAlarm();
    h.socket.hello();
    h.socket.dispatch("RESUMED", 2);
    first.serverClose(4004);
    first.dispatch("MESSAGE_CREATE", 99, userMessage());
    expect(h.connection.status()).toMatchObject({ connected: true, seq: 2, halted: null });
    expect(h.messages).toEqual([]);
  });
});

describe("GET /gateway/bot", () => {
  it("401 thì dừng", async () => {
    const h = await Harness.create((x) => {
      x.info = { ok: false, status: 401, retryAfterMs: null };
    });
    await h.connection.ensure();
    expect(h.connection.status()).toMatchObject({ phase: "halted", halted: { code: 4004 } });
    expect(h.alarm).toBeNull();
    expect(h.sockets).toHaveLength(0);
  });

  it("429 thì chờ đúng Retry-After", async () => {
    const h = await Harness.create((x) => {
      x.info = { ok: false, status: 429, retryAfterMs: 90_000 };
    });
    await h.connection.ensure();
    expect(h.alarm).toBe(h.time + 90_000);
  });

  it("hết lượt IDENTIFY thì chờ reset_after", async () => {
    const h = await Harness.create((x) => {
      x.info = { ok: true, url: "wss://g.test", remaining: 0, resetAfterMs: 3_600_000 };
    });
    await h.connection.ensure();
    expect(h.sockets).toHaveLength(0);
    expect(h.alarm).toBe(h.time + 3_600_000);
  });

  it("lỗi 5xx thì backoff tăng dần và có trần", async () => {
    const h = await Harness.create((x) => {
      x.info = { ok: false, status: 503, retryAfterMs: null };
    });
    await h.connection.ensure();
    const delays: number[] = [h.alarm! - h.time];
    for (let i = 0; i < 9; i += 1) {
      await h.fireAlarm();
      delays.push(h.alarm! - h.time);
    }
    expect(delays.slice(0, 4)).toEqual([750, 1_500, 3_000, 6_000]);
    expect(delays.at(-1)).toBe(BACKOFF_MAX_MS * 0.75);
    expect(h.connection.status().reconnectCount).toBe(10);
  });
});

describe("backoff và resume thất bại", () => {
  it("kết nối chập chờn không được reset backoff, kết nối ổn định thì được", async () => {
    const h = await Harness.create();
    const first = await h.connectReady();
    first.serverClose(1006);
    expect(h.alarm! - h.time).toBe(750);
    await h.fireAlarm();
    h.socket.hello();
    h.socket.dispatch("RESUMED", 2);
    h.socket.serverClose(1006);
    expect(h.alarm! - h.time).toBe(1_500);

    await h.fireAlarm();
    h.socket.hello();
    h.socket.dispatch("RESUMED", 3);
    h.time += STABLE_CONNECTION_MS;
    h.socket.serverClose(1006);
    expect(h.alarm! - h.time).toBe(750);
  });

  it("op 7 lặp lại liên tục thì cũng phải backoff", async () => {
    const h = await Harness.create();
    (await h.connectReady()).receive({ op: 7 });
    await h.fireAlarm();
    h.socket.hello();
    h.socket.receive({ op: 7 });
    expect(h.alarm! - h.time).toBeGreaterThan(0);
  });

  it(`RESUME hỏng ${MAX_RESUME_ATTEMPTS} lần thì IDENTIFY lại`, async () => {
    const h = await Harness.create();
    (await h.connectReady()).serverClose(1006);
    h.openError = new Error("không tới được resume_gateway_url");
    for (let i = 0; i < MAX_RESUME_ATTEMPTS; i += 1) await h.fireAlarm();
    expect(h.infoCalls).toBe(1);

    h.openError = null;
    await h.fireAlarm();
    expect(h.infoCalls).toBe(2);
    h.socket.hello();
    expect(h.socket.ops()).toEqual([2]);
  });
});

describe("watchdog", () => {
  it("bỏ socket không gửi HELLO rồi thử lại", async () => {
    const h = await Harness.create();
    await h.connection.ensure();
    const first = h.socket;
    await h.fireAlarm(); // đúng 30 giây: chưa quá hạn
    expect(first.closedWith).toBeNull();
    await h.fireAlarm();
    expect(first.closedWith).toBe(4000);
    await h.fireAlarm();
    expect(h.sockets).toHaveLength(2);
  });

  it("giữ socket khoẻ và luôn đặt alarm kế tiếp", async () => {
    const h = await Harness.create();
    const socket = await h.connectReady();
    for (let i = 0; i < 20; i += 1) {
      await h.fireAlarm();
      socket.ack();
    }
    expect(socket.closedWith).toBeNull();
    expect(h.alarm).toBe(h.time + WATCHDOG_INTERVAL_MS);
  });

  it("phát hiện timer heartbeat đã mất", async () => {
    const h = await Harness.create();
    const socket = await h.connectReady();
    h.time += INTERVAL * 3; // đồng hồ trôi mà timer không chạy
    await h.connection.onAlarm();
    expect(socket.closedWith).toBe(4000);
  });

  it("sau khi object bị nạp lại thì alarm RESUME bằng phiên đã lưu", async () => {
    const h = await Harness.create();
    const socket = await h.connectReady();
    socket.dispatch("TYPING_START", 7);
    await h.connection.ensure();
    await h.restart();
    expect(h.connection.status()).toMatchObject({ connected: false, seq: 7 });
    await h.fireAlarm();
    h.socket.hello();
    expect(h.socket.sent).toEqual([
      { op: 6, d: { token: TOKEN, session_id: "session-1", seq: 7 } },
    ]);
  });
});
