import type { Env } from "./env";

export { GatewayDO } from "./gateway/gateway-do";

export default {
  // TODO(task 0xx): xác thực chữ ký và xử lý Discord HTTP Interactions.
  async fetch(_request, _env, _ctx): Promise<Response> {
    return new Response("Not found", { status: 404 });
  },

  // TODO(task 0xx): check-in, nhắc hạn, tóm tắt tuần theo cron 5 phút.
  async scheduled(_controller, _env, _ctx): Promise<void> {},
} satisfies ExportedHandler<Env>;
