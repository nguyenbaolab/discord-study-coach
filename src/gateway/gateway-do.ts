import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";

// TODO(task 024): giữ kết nối Discord Gateway (heartbeat, resume, alarm nối lại).
export class GatewayDO extends DurableObject<Env> {}
