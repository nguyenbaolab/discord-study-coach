import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { toLocalDate } from "../src/time";

describe("worker skeleton", () => {
  it("answers 404 for any request", async () => {
    const response = await exports.default.fetch("https://example.test/");
    expect(response.status).toBe(404);
  });

  it("can address the GatewayDO binding", () => {
    expect(env.GATEWAY.idFromName("gateway")).toBeDefined();
  });
});

describe("toLocalDate", () => {
  const zone = "Europe/Helsinki";

  it("uses winter time (UTC+2)", () => {
    expect(toLocalDate(new Date("2026-12-01T21:59:59Z"), zone)).toBe("2026-12-01");
    expect(toLocalDate(new Date("2026-12-01T22:00:00Z"), zone)).toBe("2026-12-02");
  });

  it("uses summer time (UTC+3)", () => {
    expect(toLocalDate(new Date("2026-07-01T20:59:59Z"), zone)).toBe("2026-07-01");
    expect(toLocalDate(new Date("2026-07-01T21:00:00Z"), zone)).toBe("2026-07-02");
  });
});
