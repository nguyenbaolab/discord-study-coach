/** Hằng số, dựng và đọc payload Discord Gateway v10 (JSON). Thuần, không I/O. */
import type { GatewayMessage } from "../handlers/gateway-message";

export const Opcode = {
  Dispatch: 0,
  Heartbeat: 1,
  Identify: 2,
  Resume: 6,
  Reconnect: 7,
  InvalidSession: 9,
  Hello: 10,
  HeartbeatAck: 11,
} as const;

/**
 * GUILDS | GUILD_MESSAGES | MESSAGE_CONTENT (privileged, phải bật trong Developer
 * Portal). Không xin DIRECT_MESSAGES vì tin nhắn riêng bị bộ lọc guild loại bỏ.
 */
export const INTENTS = (1 << 0) | (1 << 9) | (1 << 15);

export interface GatewayPayload {
  op: number;
  d: unknown;
  s: number | null;
  t: string | null;
}

export interface OutgoingPayload {
  op: number;
  d: unknown;
}

/** Trả về `null` nếu frame không phải payload Gateway hợp lệ (không phải chuỗi JSON có `op`). */
export function parsePayload(data: unknown): GatewayPayload | null {
  if (typeof data !== "string") return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.op !== "number") return null;
  return {
    op: value.op,
    d: value.d ?? null,
    s: typeof value.s === "number" ? value.s : null,
    t: typeof value.t === "string" ? value.t : null,
  };
}

export function readHeartbeatInterval(d: unknown): number | null {
  if (!isRecord(d)) return null;
  const interval = d.heartbeat_interval;
  return typeof interval === "number" && interval > 0 ? interval : null;
}

export function readReady(d: unknown): { sessionId: string; resumeUrl: string } | null {
  if (!isRecord(d)) return null;
  const { session_id: sessionId, resume_gateway_url: resumeUrl } = d;
  if (typeof sessionId !== "string" || typeof resumeUrl !== "string") return null;
  return { sessionId, resumeUrl };
}

/**
 * Lọc `MESSAGE_CREATE`: chỉ tin của người (không phải bot) trong guild được cấu hình.
 * Trả nguyên object gốc của Discord (còn đủ các trường khác ngoài `GatewayMessage`).
 */
export function toUserMessage(d: unknown, guildId: string): GatewayMessage | null {
  if (!isRecord(d) || !isRecord(d.author)) return null;
  const { author } = d;
  if (
    typeof d.id !== "string" ||
    typeof d.channel_id !== "string" ||
    typeof d.content !== "string" ||
    typeof d.timestamp !== "string" ||
    typeof author.id !== "string" ||
    typeof author.username !== "string"
  ) {
    return null;
  }
  if (author.bot === true || d.guild_id !== guildId) return null;
  return d as unknown as GatewayMessage;
}

export function heartbeatPayload(seq: number | null): OutgoingPayload {
  return { op: Opcode.Heartbeat, d: seq };
}

export function identifyPayload(token: string): OutgoingPayload {
  return {
    op: Opcode.Identify,
    d: {
      token,
      intents: INTENTS,
      properties: { os: "linux", browser: "cloudflare-worker", device: "cloudflare-worker" },
    },
  };
}

export function resumePayload(token: string, sessionId: string, seq: number): OutgoingPayload {
  return { op: Opcode.Resume, d: { token, session_id: sessionId, seq } };
}

/** Thêm `v=10&encoding=json` và đổi `wss:` sang `https:` để mở bằng `fetch` của Workers. */
export function buildGatewayUrl(base: string): string {
  const url = new URL(base.replace(/^ws(s?):/i, "http$1:"));
  url.searchParams.set("v", "10");
  url.searchParams.set("encoding", "json");
  return url.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
