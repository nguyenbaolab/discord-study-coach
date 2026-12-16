import { handleInteraction, type InteractionDeps } from "./discord/interactions";
import type { Env } from "./env";
import { updateBoard } from "./jobs/board";
import { slashRanker } from "./jobs/ranking";
import { createRuntime } from "./jobs/runtime";
import { runScheduled } from "./jobs/scheduled";
import { scheduledClock } from "./logic/schedule";

export { GatewayDO } from "./gateway/gateway-do";

function interactionDeps(env: Env): InteractionDeps {
  return {
    rankNextTasks: slashRanker(env.TIMEZONE),
    onTasksChanged: (current) => updateBoard(createRuntime(current)),
  };
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    // Interactions Endpoint URL của Discord (tự kiểm chữ ký, chỉ nhận POST).
    if (pathname === "/interactions") {
      return handleInteraction(request, env, ctx, interactionDeps(env));
    }
    if (request.method === "GET" && pathname === "/health") {
      return Response.json({ ok: true });
    }
    // Chỉ đọc trạng thái kết nối Gateway (không có dữ liệu bí mật, không mở kết nối).
    // `/ensure` cố ý không mở ra ngoài: chỉ cron gọi được qua binding.
    if (request.method === "GET" && pathname === "/status") {
      return env.GATEWAY.getByName("gateway").fetch("https://gateway/status");
    }
    return new Response("Not found", { status: 404 });
  },

  async scheduled(controller, env, _ctx): Promise<void> {
    const now = new Date();
    await runScheduled(env, {
      now: () => scheduledClock(controller.scheduledTime, now),
    });
  },
} satisfies ExportedHandler<Env>;
