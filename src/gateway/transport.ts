/** I/O thật: REST `GET /gateway/bot` và WebSocket đi ra bằng `fetch` của Workers. */
import type { GatewayInfoResult, GatewaySocket } from "./connection";

const GATEWAY_BOT_URL = "https://discord.com/api/v10/gateway/bot";
const USER_AGENT = "DiscordBot (cloudflare-worker, 1.0)";
export const CONNECT_TIMEOUT_MS = 15_000;

export async function fetchGatewayInfo(token: string): Promise<GatewayInfoResult> {
  return withTimeout(async (signal) => {
    const response = await fetch(GATEWAY_BOT_URL, {
      headers: { Authorization: `Bot ${token}`, "User-Agent": USER_AGENT },
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      const seconds = Number(response.headers.get("Retry-After") ?? Number.NaN);
      return {
        ok: false,
        status: response.status,
        retryAfterMs: Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : null,
      };
    }
    const body = await response.json<{
      url?: unknown;
      session_start_limit?: { remaining?: number; reset_after?: number };
    }>();
    if (typeof body.url !== "string") throw new Error("GET /gateway/bot thiếu trường url");
    return {
      ok: true,
      url: body.url,
      remaining: body.session_start_limit?.remaining ?? 1,
      resetAfterMs: body.session_start_limit?.reset_after ?? 0,
    };
  });
}

/** `url` phải là `https:` (xem `buildGatewayUrl`). */
export async function openSocket(url: string): Promise<GatewaySocket> {
  return withTimeout(async (signal) => {
    const response = await fetch(url, { headers: { Upgrade: "websocket" }, signal });
    const socket = response.webSocket;
    if (!socket) {
      await response.body?.cancel();
      throw new Error(`nâng cấp WebSocket thất bại, HTTP ${response.status}`);
    }
    return wrapSocket(socket);
  });
}

function wrapSocket(socket: WebSocket): GatewaySocket {
  return {
    listen({ onMessage, onClose }) {
      socket.addEventListener("message", (event) => onMessage(event.data));
      socket.addEventListener("close", (event) => onClose(event.code, event.reason));
      // Lỗi socket không chắc kèm sự kiện close; coi như đứt bất thường (1006).
      socket.addEventListener("error", () => onClose(1006, "lỗi WebSocket"));
      socket.accept();
    },
    send: (data) => socket.send(data),
    close: (code, reason) => socket.close(code, reason),
  };
}

/** Chỉ giới hạn thời gian mở kết nối; xong thì huỷ đồng hồ để không cắt socket đang sống. */
async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("hết thời gian chờ kết nối Discord")),
    CONNECT_TIMEOUT_MS,
  );
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}
