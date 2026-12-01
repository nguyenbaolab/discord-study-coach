/**
 * Vòng đời kết nối Gateway: mở socket, heartbeat, lưu phiên, nối lại, watchdog.
 * Mọi I/O đi qua `ConnectionDeps` để test bằng socket giả, không cần mạng.
 */
import type { GatewayMessage } from "../handlers/gateway-message";
import {
  type Effect,
  initialMachineState,
  type MachineEvent,
  type MachineState,
  type Phase,
  transition,
} from "./machine";
import {
  chooseHandshake,
  CLOSE_DROP_SESSION,
  CLOSE_KEEP_SESSION,
  classifyCloseCode,
  describeFatalCode,
  EMPTY_SESSION,
  HANDSHAKE_TIMEOUT_MS,
  HEARTBEAT_GRACE_MS,
  MAX_RESUME_ATTEMPTS,
  type RetryDelay,
  retryDelayMs,
  type Session,
  STABLE_CONNECTION_MS,
  WATCHDOG_INTERVAL_MS,
} from "./policy";
import { buildGatewayUrl, type OutgoingPayload, parsePayload } from "./protocol";

export interface SocketListeners {
  onMessage(data: unknown): void;
  onClose(code: number, reason: string): void;
}

export interface GatewaySocket {
  /** Gắn listener và bắt đầu nhận frame. Gọi đúng một lần. */
  listen(listeners: SocketListeners): void;
  send(data: string): void;
  close(code: number, reason: string): void;
}

export type GatewayInfoResult =
  | { ok: true; url: string; remaining: number; resetAfterMs: number }
  | { ok: false; status: number; retryAfterMs: number | null };

export interface GatewayStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  setAlarm(scheduledTime: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface ConnectionDeps {
  token: string;
  guildId: string;
  storage: GatewayStorage;
  fetchGatewayInfo(): Promise<GatewayInfoResult>;
  openSocket(url: string): Promise<GatewaySocket>;
  /** Không được ném lỗi ra ngoài làm hỏng kết nối; lỗi đồng bộ vẫn được bắt ở đây. */
  onMessage(message: GatewayMessage): void;
  now(): number;
  random(): number;
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(handle: unknown): void;
}

interface Halted {
  code: number;
  reason: string;
  at: number;
  /** Băm của token lúc bị dừng: đổi token thì được phép nối lại. */
  tokenFingerprint: string;
}

interface Meta {
  reconnectCount: number;
  /** Số lần liên tiếp thất bại, dùng cho backoff. */
  attempts: number;
  resumeFailures: number;
  nextAttemptAt: number;
  halted: Halted | null;
}

export interface GatewayStatus {
  connected: boolean;
  /** Epoch ms của ACK gần nhất kể từ khi object được nạp. */
  lastHeartbeatAck: number | null;
  seq: number | null;
  reconnectCount: number;
  phase: Phase | "disconnected" | "halted";
  nextAttemptAt: number | null;
  halted: { code: number; reason: string; at: number } | null;
}

interface Live {
  socket: GatewaySocket;
  machine: MachineState;
  isResume: boolean;
  readyAt: number | null;
  lastFrameAt: number;
  lastHeartbeatAt: number;
}

const SESSION_KEY = "session";
const META_KEY = "meta";

const INITIAL_META: Meta = {
  reconnectCount: 0,
  attempts: 0,
  resumeFailures: 0,
  nextAttemptAt: 0,
  halted: null,
};

export class GatewayConnection {
  private session: Session = EMPTY_SESSION;
  private meta: Meta = { ...INITIAL_META };
  private tokenFingerprint = "";
  private live: Live | null = null;
  private connecting: Promise<void> | null = null;
  /** Tăng mỗi khi bỏ socket hiện tại; sự kiện của socket cũ bị lờ đi. */
  private generation = 0;
  private heartbeatTimer: unknown = null;
  private lastHeartbeatAck: number | null = null;

  constructor(private readonly deps: ConnectionDeps) {}

  /** Nạp trạng thái đã lưu. Phải chạy xong trước mọi lời gọi khác. */
  async load(): Promise<void> {
    this.tokenFingerprint = await fingerprint(this.deps.token);
    this.session = (await this.deps.storage.get<Session>(SESSION_KEY)) ?? EMPTY_SESSION;
    this.meta = { ...INITIAL_META, ...(await this.deps.storage.get<Meta>(META_KEY)) };
    if (this.meta.halted && this.meta.halted.tokenFingerprint !== this.tokenFingerprint) {
      console.log("[gateway] token đã đổi, bỏ trạng thái dừng");
      this.clearHalt();
    }
  }

  /**
   * Bảo đảm đang kết nối; gọi lặp lại vô hại. Không vượt qua backoff đang chờ.
   * `force` bỏ trạng thái dừng và backoff (sau khi đã sửa cấu hình).
   */
  async ensure(options: { force?: boolean } = {}): Promise<void> {
    if (options.force) {
      if (this.meta.halted) this.clearHalt();
      else this.saveMeta({ attempts: 0, nextAttemptAt: 0 });
    }
    await this.checkHealth();
  }

  async onAlarm(): Promise<void> {
    await this.checkHealth();
  }

  status(): GatewayStatus {
    const { halted, nextAttemptAt, reconnectCount } = this.meta;
    const phase = halted ? "halted" : (this.live?.machine.phase ?? "disconnected");
    return {
      connected: this.live?.machine.phase === "ready",
      lastHeartbeatAck: this.lastHeartbeatAck,
      seq: this.session.seq,
      reconnectCount,
      phase,
      nextAttemptAt: !halted && !this.live && nextAttemptAt > 0 ? nextAttemptAt : null,
      halted: halted ? { code: halted.code, reason: halted.reason, at: halted.at } : null,
    };
  }

  /** Watchdog: socket chết thì bỏ, chưa có socket thì mở (khi hết backoff). */
  private async checkHealth(): Promise<void> {
    if (this.meta.halted) {
      await this.deps.storage.deleteAlarm();
      return;
    }
    if (this.connecting) return this.connecting;

    const now = this.deps.now();
    if (this.live) {
      const problem = staleReason(this.live, now);
      if (problem) {
        this.disconnect(true, CLOSE_KEEP_SESSION, problem, "backoff");
        return;
      }
      if (this.meta.attempts > 0 && isStable(this.live.readyAt, now)) {
        this.saveMeta({ attempts: 0 });
      }
      await this.deps.storage.setAlarm(now + WATCHDOG_INTERVAL_MS);
      return;
    }

    if (now < this.meta.nextAttemptAt) {
      await this.deps.storage.setAlarm(this.meta.nextAttemptAt);
      return;
    }
    this.connecting = this.open().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async open(): Promise<void> {
    const generation = ++this.generation;
    if (this.meta.resumeFailures >= MAX_RESUME_ATTEMPTS) {
      console.warn("[gateway] RESUME thất bại nhiều lần, chuyển sang IDENTIFY");
      this.saveSession(EMPTY_SESSION);
      this.saveMeta({ resumeFailures: 0 });
    }
    const handshake = chooseHandshake(this.session);
    const isResume = handshake.type === "resume";

    try {
      // Đặt watchdog trước khi làm I/O, phòng khi object bị tắt giữa chừng.
      await this.deps.storage.setAlarm(this.deps.now() + WATCHDOG_INTERVAL_MS);

      let url: string;
      if (handshake.type === "resume") {
        url = handshake.url;
      } else {
        const info = await this.deps.fetchGatewayInfo();
        if (generation !== this.generation) return;
        if (!info.ok) {
          if (info.status === 401) {
            this.halt(4004, "GET /gateway/bot trả 401");
            return;
          }
          console.warn(`[gateway] GET /gateway/bot lỗi HTTP ${info.status}`);
          this.retryLater(
            info.retryAfterMs === null ? "backoff" : { atLeastMs: info.retryAfterMs },
            false,
          );
          return;
        }
        if (info.remaining <= 0) {
          console.error(`[gateway] hết lượt IDENTIFY, chờ ${info.resetAfterMs} ms`);
          this.retryLater({ atLeastMs: info.resetAfterMs }, false);
          return;
        }
        url = info.url;
      }

      const socket = await this.deps.openSocket(buildGatewayUrl(url));
      if (generation !== this.generation) {
        safeClose(socket, CLOSE_DROP_SESSION, "kết nối thừa");
        return;
      }
      const now = this.deps.now();
      this.live = {
        socket,
        machine: initialMachineState(this.session),
        isResume,
        readyAt: null,
        lastFrameAt: now,
        lastHeartbeatAt: now,
      };
      socket.listen({
        onMessage: (data) => this.onFrame(generation, data),
        onClose: (code, reason) => this.onClose(generation, code, reason),
      });
    } catch (error) {
      if (generation !== this.generation) return;
      console.warn("[gateway] không mở được kết nối:", errorText(error));
      if (this.live) this.disconnect(true, CLOSE_KEEP_SESSION, "lỗi khi mở socket", "backoff");
      else this.retryLater("backoff", isResume);
    }
  }

  private onFrame(generation: number, data: unknown): void {
    if (generation !== this.generation || !this.live) return;
    this.live.lastFrameAt = this.deps.now();
    const payload = parsePayload(data);
    if (!payload) {
      console.warn("[gateway] bỏ qua frame không đọc được");
      return;
    }
    this.apply({ type: "payload", payload });
  }

  private onClose(generation: number, code: number, reason: string): void {
    if (generation !== this.generation || !this.live) return;
    const decision = classifyCloseCode(code);
    console.warn(`[gateway] socket đóng, mã ${code} ${reason}`);
    if (decision === "fatal") {
      this.halt(code, reason);
      return;
    }
    this.disconnect(decision === "resume", CLOSE_KEEP_SESSION, `đóng với mã ${code}`, "backoff");
  }

  private onHeartbeatTimer(generation: number): void {
    if (generation !== this.generation || !this.live) return;
    this.heartbeatTimer = null;
    this.live.lastHeartbeatAt = this.deps.now();
    this.apply({ type: "heartbeat_due" });
  }

  private apply(event: MachineEvent): void {
    const live = this.live;
    if (!live) return;
    const generation = this.generation;
    const { state, effects } = transition(live.machine, event, this.deps);
    live.machine = state;
    if (state.session !== this.session) this.saveSession(state.session);
    for (const effect of effects) {
      // Một effect trước đó có thể đã bỏ socket (gửi lỗi, ngắt kết nối).
      if (generation !== this.generation) return;
      this.run(live, effect);
    }
  }

  private run(live: Live, effect: Effect): void {
    switch (effect.type) {
      case "send":
        this.send(live, effect.payload);
        break;
      case "schedule_heartbeat": {
        this.stopHeartbeat();
        const generation = this.generation;
        this.heartbeatTimer = this.deps.setTimer(
          () => this.onHeartbeatTimer(generation),
          effect.delayMs,
        );
        break;
      }
      case "heartbeat_ack":
        this.lastHeartbeatAck = this.deps.now();
        break;
      case "ready":
        live.readyAt = this.deps.now();
        this.saveMeta({ resumeFailures: 0, nextAttemptAt: 0 });
        console.log(`[gateway] ${live.isResume ? "đã resume" : "đã sẵn sàng"}`);
        break;
      case "message":
        try {
          this.deps.onMessage(effect.message);
        } catch (error) {
          console.error("[gateway] lỗi khi chuyển tin nhắn:", errorText(error));
        }
        break;
      case "disconnect":
        this.disconnect(effect.resume, effect.closeCode, effect.reason, effect.delay);
        break;
    }
  }

  private send(live: Live, payload: OutgoingPayload): void {
    try {
      live.socket.send(JSON.stringify(payload));
    } catch (error) {
      console.warn("[gateway] gửi thất bại:", errorText(error));
      this.disconnect(true, CLOSE_KEEP_SESSION, "gửi thất bại", "backoff");
    }
  }

  private disconnect(resume: boolean, closeCode: number, reason: string, delay: RetryDelay): void {
    const live = this.live;
    if (!live) return;
    console.warn(`[gateway] ngắt kết nối: ${reason}`);
    this.dropSocket(closeCode, reason);
    if (!resume) this.saveSession(EMPTY_SESSION);
    const resumeFailed = resume && live.isResume && live.readyAt === null;
    this.retryLater(delay, resumeFailed, live.readyAt);
  }

  private retryLater(delay: RetryDelay, resumeFailed: boolean, readyAt: number | null = null): void {
    const now = this.deps.now();
    const attempts = isStable(readyAt, now) ? 1 : this.meta.attempts + 1;
    const nextAttemptAt = now + retryDelayMs(delay, attempts, () => this.deps.random());
    this.saveMeta({
      attempts,
      nextAttemptAt,
      reconnectCount: this.meta.reconnectCount + 1,
      resumeFailures: this.meta.resumeFailures + (resumeFailed ? 1 : 0),
    });
    this.report(this.deps.storage.setAlarm(nextAttemptAt));
  }

  /** Dừng hẳn: không alarm, không tự nối lại cho đến khi đổi token hoặc `force`. */
  private halt(code: number, detail: string): void {
    const reason = describeFatalCode(code);
    console.error(
      `[gateway] DỪNG, không nối lại. Mã ${code}: ${reason}. ${detail}. ` +
        "Sửa xong cần đổi DISCORD_BOT_TOKEN hoặc gọi /ensure?force=1.",
    );
    this.dropSocket(CLOSE_DROP_SESSION, "dừng");
    this.saveSession(EMPTY_SESSION);
    this.saveMeta({
      halted: { code, reason, at: this.deps.now(), tokenFingerprint: this.tokenFingerprint },
    });
    this.report(this.deps.storage.deleteAlarm());
  }

  private clearHalt(): void {
    this.saveMeta({ halted: null, attempts: 0, resumeFailures: 0, nextAttemptAt: 0 });
  }

  private dropSocket(closeCode: number, reason: string): void {
    this.generation += 1;
    this.stopHeartbeat();
    const live = this.live;
    this.live = null;
    if (live) safeClose(live.socket, closeCode, reason);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer === null) return;
    this.deps.clearTimer(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private saveSession(session: Session): void {
    this.session = session;
    this.report(this.deps.storage.put(SESSION_KEY, session));
  }

  private saveMeta(changes: Partial<Meta>): void {
    this.meta = { ...this.meta, ...changes };
    this.report(this.deps.storage.put(META_KEY, this.meta));
  }

  /** Ghi storage không chờ (Durable Object tự giữ thứ tự), chỉ log nếu lỗi. */
  private report(operation: Promise<void>): void {
    operation.catch((error) => console.error("[gateway] lỗi storage:", errorText(error)));
  }
}

function staleReason(live: Live, now: number): string | null {
  const { phase, heartbeatIntervalMs } = live.machine;
  if (phase !== "ready" && now - live.lastFrameAt > HANDSHAKE_TIMEOUT_MS) {
    return "bắt tay quá hạn";
  }
  if (
    heartbeatIntervalMs !== null &&
    now - live.lastHeartbeatAt > heartbeatIntervalMs * 2 + HEARTBEAT_GRACE_MS
  ) {
    return "heartbeat ngừng chạy";
  }
  return null;
}

function isStable(readyAt: number | null, now: number): boolean {
  return readyAt !== null && now - readyAt >= STABLE_CONNECTION_MS;
}

function safeClose(socket: GatewaySocket, code: number, reason: string): void {
  try {
    // Lý do đóng của WebSocket bị giới hạn 123 byte nên chỉ gửi mã.
    socket.close(code, "");
  } catch (error) {
    console.warn(`[gateway] đóng socket lỗi (${reason}):`, errorText(error));
  }
}

async function fingerprint(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest).slice(0, 8), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
