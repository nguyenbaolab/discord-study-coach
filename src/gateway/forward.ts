import type { Env } from "../env";
import type { GatewayMessage } from "../handlers/gateway-message";

type MessageHandler = (env: Env, msg: GatewayMessage) => Promise<void>;

/** Chạy handler qua `waitUntil`; handler lỗi chỉ bị log, không ảnh hưởng kết nối. */
export function createMessageForwarder(
  env: Env,
  ctx: Pick<DurableObjectState, "waitUntil">,
  handler: MessageHandler,
): (message: GatewayMessage) => void {
  return (message) => {
    ctx.waitUntil(
      (async () => handler(env, message))().catch((error: unknown) => {
        console.error(`[gateway] handler lỗi với tin ${message.id}:`, error);
      }),
    );
  };
}
