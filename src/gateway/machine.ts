/**
 * Máy trạng thái opcode của MỘT socket. Thuần: nhận sự kiện, trả trạng thái mới và
 * danh sách việc cần làm; `connection.ts` thực hiện các việc đó.
 */
import type { GatewayMessage } from "../handlers/gateway-message";
import {
  CLOSE_DROP_SESSION,
  CLOSE_KEEP_SESSION,
  chooseHandshake,
  EMPTY_SESSION,
  type RetryDelay,
  type Session,
} from "./policy";
import {
  type GatewayPayload,
  heartbeatPayload,
  identifyPayload,
  Opcode,
  type OutgoingPayload,
  readHeartbeatInterval,
  readReady,
  resumePayload,
  toUserMessage,
} from "./protocol";

export type Phase = "awaiting_hello" | "authenticating" | "ready";

export interface MachineState {
  phase: Phase;
  /** Chỉ được thay bằng object mới khi có thay đổi, để bên gọi biết lúc nào cần lưu. */
  session: Session;
  heartbeatIntervalMs: number | null;
  /** Đã gửi heartbeat theo chu kỳ và chưa nhận ACK. */
  awaitingAck: boolean;
}

export type MachineEvent = { type: "payload"; payload: GatewayPayload } | { type: "heartbeat_due" };

export type Effect =
  | { type: "send"; payload: OutgoingPayload }
  | { type: "schedule_heartbeat"; delayMs: number }
  | { type: "heartbeat_ack" }
  | { type: "ready" }
  | { type: "message"; message: GatewayMessage }
  | {
      type: "disconnect";
      /** `false`: bỏ phiên, lần sau IDENTIFY. */
      resume: boolean;
      closeCode: number;
      reason: string;
      delay: RetryDelay;
    };

export interface MachineContext {
  token: string;
  guildId: string;
  random: () => number;
}

export interface Transition {
  state: MachineState;
  effects: Effect[];
}

export function initialMachineState(session: Session): MachineState {
  return { phase: "awaiting_hello", session, heartbeatIntervalMs: null, awaitingAck: false };
}

export function transition(
  state: MachineState,
  event: MachineEvent,
  context: MachineContext,
): Transition {
  if (event.type === "heartbeat_due") return onHeartbeatDue(state);

  const { payload } = event;
  switch (payload.op) {
    case Opcode.Hello:
      return onHello(state, payload.d, context);
    case Opcode.Dispatch:
      return onDispatch(state, payload, context);
    case Opcode.HeartbeatAck:
      return { state: { ...state, awaitingAck: false }, effects: [{ type: "heartbeat_ack" }] };
    case Opcode.Heartbeat:
      // Discord đòi heartbeat ngay; không đụng `awaitingAck` để tránh báo chết nhầm.
      return { state, effects: [{ type: "send", payload: heartbeatPayload(state.session.seq) }] };
    case Opcode.Reconnect:
      return disconnect(state, true, "server yêu cầu nối lại (op 7)", "immediate");
    case Opcode.InvalidSession:
      if (payload.d === true) {
        return disconnect(state, true, "invalid session, còn resume được", {
          atLeastMs: randomInvalidSessionDelay(context.random),
        });
      }
      return disconnect(
        { ...state, session: EMPTY_SESSION },
        false,
        "invalid session, phải identify lại",
        { atLeastMs: randomInvalidSessionDelay(context.random) },
      );
    default:
      return { state, effects: [] };
  }
}

function onHello(state: MachineState, d: unknown, context: MachineContext): Transition {
  if (state.phase !== "awaiting_hello") return { state, effects: [] };
  const interval = readHeartbeatInterval(d);
  if (interval === null) return disconnect(state, true, "HELLO không hợp lệ", "backoff");

  const handshake = chooseHandshake(state.session);
  const payload =
    handshake.type === "resume"
      ? resumePayload(context.token, handshake.sessionId, handshake.seq)
      : identifyPayload(context.token);
  // IDENTIFY mở phiên mới: seq cũ (nếu còn sót) không còn nghĩa.
  const session = handshake.type === "resume" ? state.session : EMPTY_SESSION;

  return {
    state: { ...state, session, phase: "authenticating", heartbeatIntervalMs: interval },
    effects: [
      // Jitter cho heartbeat đầu tiên theo tài liệu Discord.
      { type: "schedule_heartbeat", delayMs: Math.floor(interval * context.random()) },
      { type: "send", payload },
    ],
  };
}

function onHeartbeatDue(state: MachineState): Transition {
  if (state.heartbeatIntervalMs === null) return { state, effects: [] };
  if (state.awaitingAck) return disconnect(state, true, "mất heartbeat ACK", "backoff");
  return {
    state: { ...state, awaitingAck: true },
    effects: [
      { type: "send", payload: heartbeatPayload(state.session.seq) },
      { type: "schedule_heartbeat", delayMs: state.heartbeatIntervalMs },
    ],
  };
}

function onDispatch(
  state: MachineState,
  payload: GatewayPayload,
  context: MachineContext,
): Transition {
  let session = payload.s === null ? state.session : { ...state.session, seq: payload.s };

  if (payload.t === "READY") {
    const ready = readReady(payload.d);
    if (ready === null) {
      return disconnect(
        { ...state, session: EMPTY_SESSION },
        false,
        "READY không hợp lệ",
        "backoff",
      );
    }
    session = { ...session, ...ready };
    return { state: { ...state, session, phase: "ready" }, effects: [{ type: "ready" }] };
  }

  if (payload.t === "RESUMED") {
    return { state: { ...state, session, phase: "ready" }, effects: [{ type: "ready" }] };
  }

  const effects: Effect[] = [];
  if (payload.t === "MESSAGE_CREATE") {
    const message = toUserMessage(payload.d, context.guildId);
    if (message !== null) effects.push({ type: "message", message });
  }
  return { state: { ...state, session }, effects };
}

function disconnect(
  state: MachineState,
  resume: boolean,
  reason: string,
  delay: RetryDelay,
): Transition {
  const closeCode = resume ? CLOSE_KEEP_SESSION : CLOSE_DROP_SESSION;
  return { state, effects: [{ type: "disconnect", resume, closeCode, reason, delay }] };
}

/** Discord khuyên chờ ngẫu nhiên 1–5 giây sau invalid session. */
function randomInvalidSessionDelay(random: () => number): number {
  return Math.floor(1_000 + random() * 4_000);
}
