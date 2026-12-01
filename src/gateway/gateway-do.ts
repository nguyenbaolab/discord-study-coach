import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { handleGatewayMessage } from "../handlers/gateway-message";
import { GatewayConnection } from "./connection";
import { createMessageForwarder } from "./forward";
import { fetchGatewayInfo, openSocket } from "./transport";

/**
 * Giữ MỘT kết nối Discord Gateway. Dùng duy nhất một instance:
 * `env.GATEWAY.getByName("gateway")`.
 *
 * Endpoint nội bộ (chỉ Worker gọi được qua binding), cả hai trả `GatewayStatus`:
 * - `/ensure`: bảo đảm đang kết nối (cron gọi định kỳ). `?force=1` bỏ trạng thái dừng.
 * - `/status`: chỉ đọc, không mở kết nối.
 */
export class GatewayDO extends DurableObject<Env> {
  private readonly connection: GatewayConnection;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.connection = new GatewayConnection({
      token: env.DISCORD_BOT_TOKEN,
      guildId: env.GUILD_ID,
      storage: {
        get: <T>(key: string) => ctx.storage.get<T>(key),
        put: (key, value) => ctx.storage.put(key, value),
        setAlarm: (time) => ctx.storage.setAlarm(time),
        deleteAlarm: () => ctx.storage.deleteAlarm(),
      },
      fetchGatewayInfo: () => fetchGatewayInfo(env.DISCORD_BOT_TOKEN),
      openSocket,
      onMessage: createMessageForwarder(env, ctx, handleGatewayMessage),
      now: () => Date.now(),
      random: () => Math.random(),
      setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    });
    ctx.blockConcurrencyWhile(() => this.connection.load());
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/ensure":
        await this.connection.ensure({ force: url.searchParams.get("force") === "1" });
        return Response.json(this.connection.status());
      case "/status":
        return Response.json(this.connection.status());
      default:
        return new Response("Not found", { status: 404 });
    }
  }

  /** Watchdog: nối lại khi socket chết hoặc object vừa được nạp lại (ví dụ sau deploy). */
  override async alarm(): Promise<void> {
    await this.connection.onAlarm();
  }
}
