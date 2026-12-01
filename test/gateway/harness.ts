// Socket, storage, đồng hồ và timer giả để chạy GatewayConnection không cần mạng.
import {
  type ConnectionDeps,
  GatewayConnection,
  type GatewayInfoResult,
  type GatewaySocket,
  type SocketListeners,
} from "../../src/gateway/connection";
import type { GatewayMessage } from "../../src/handlers/gateway-message";

export const GUILD = "guild-1";
export const TOKEN = "fake-token";
export const INTERVAL = 40_000;
export const RESUME_URL = "wss://resume.example.test";

export class FakeSocket implements GatewaySocket {
  listeners: SocketListeners | null = null;
  sent: { op: number; d: any }[] = [];
  closedWith: number | null = null;
  failSend = false;

  constructor(readonly url: string) {}

  listen(listeners: SocketListeners): void {
    this.listeners = listeners;
  }

  send(data: string): void {
    if (this.failSend || this.closedWith !== null) throw new Error("socket đã đóng");
    this.sent.push(JSON.parse(data));
  }

  close(code: number): void {
    this.closedWith ??= code;
  }

  // Phía server
  receive(payload: unknown): void {
    this.listeners?.onMessage(JSON.stringify(payload));
  }

  hello(interval = INTERVAL): void {
    this.receive({ op: 10, d: { heartbeat_interval: interval } });
  }

  dispatch(t: string, s: number, d: unknown = {}): void {
    this.receive({ op: 0, t, s, d });
  }

  ready(s = 1): void {
    this.dispatch("READY", s, { session_id: "session-1", resume_gateway_url: RESUME_URL });
  }

  ack(): void {
    this.receive({ op: 11 });
  }

  serverClose(code: number): void {
    this.listeners?.onClose(code, "");
  }

  ops(): number[] {
    return this.sent.map((payload) => payload.op);
  }
}

export function userMessage(overrides: Record<string, unknown> = {}) {
  return {
    id: "m1",
    channel_id: "c1",
    guild_id: GUILD,
    author: { id: "u1", username: "an" },
    content: "xin chào",
    timestamp: "2026-12-01T10:00:00.000000+00:00",
    ...overrides,
  };
}

export class Harness {
  time = 1_000_000;
  /** Luôn trả 0.5 nên mọi jitter đoán trước được. */
  randomValue = 0.5;
  token = TOKEN;
  data = new Map<string, unknown>();
  alarm: number | null = null;
  sockets: FakeSocket[] = [];
  messages: GatewayMessage[] = [];
  infoCalls = 0;
  info: GatewayInfoResult = {
    ok: true,
    url: "wss://gateway.example.test",
    remaining: 999,
    resetAfterMs: 0,
  };
  openError: Error | null = null;
  onMessage: (message: GatewayMessage) => void = (message) => this.messages.push(message);
  private timers = new Map<number, { at: number; callback: () => void }>();
  private nextTimer = 1;
  connection!: GatewayConnection;

  static async create(setup?: (harness: Harness) => void): Promise<Harness> {
    const harness = new Harness();
    setup?.(harness);
    await harness.restart();
    return harness;
  }

  /** Như Durable Object bị tắt rồi nạp lại: mất bộ nhớ và timer, giữ storage và alarm. */
  async restart(): Promise<void> {
    this.timers.clear();
    this.connection = new GatewayConnection(this.deps());
    await this.connection.load();
  }

  get socket(): FakeSocket {
    const socket = this.sockets.at(-1);
    if (!socket) throw new Error("chưa mở socket nào");
    return socket;
  }

  get timerCount(): number {
    return this.timers.size;
  }

  stored<T>(key: "session" | "meta"): T {
    return this.data.get(key) as T;
  }

  /** Cho thời gian trôi, chạy các timer đến hạn theo thứ tự (không tự chạy alarm). */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].callback();
    }
    this.time = end;
  }

  /** Nhảy tới giờ alarm đã đặt rồi gọi alarm, như runtime. */
  async fireAlarm(): Promise<void> {
    if (this.alarm === null) throw new Error("không có alarm");
    this.advance(Math.max(0, this.alarm - this.time));
    this.alarm = null;
    await this.connection.onAlarm();
  }

  /** ensure → HELLO → READY. */
  async connectReady(): Promise<FakeSocket> {
    await this.connection.ensure();
    this.socket.hello();
    this.socket.ready();
    return this.socket;
  }

  private deps(): ConnectionDeps {
    return {
      token: this.token,
      guildId: GUILD,
      storage: {
        get: async <T>(key: string) => structuredClone(this.data.get(key)) as T | undefined,
        put: async (key, value) => {
          this.data.set(key, structuredClone(value));
        },
        setAlarm: async (time) => {
          this.alarm = time;
        },
        deleteAlarm: async () => {
          this.alarm = null;
        },
      },
      fetchGatewayInfo: async () => {
        this.infoCalls += 1;
        return this.info;
      },
      openSocket: async (url) => {
        if (this.openError) throw this.openError;
        const socket = new FakeSocket(url);
        this.sockets.push(socket);
        return socket;
      },
      onMessage: (message) => this.onMessage(message),
      now: () => this.time,
      random: () => this.randomValue,
      setTimer: (callback, delayMs) => {
        const id = this.nextTimer++;
        this.timers.set(id, { at: this.time + delayMs, callback });
        return id;
      },
      clearTimer: (handle) => {
        this.timers.delete(handle as number);
      },
    };
  }
}
