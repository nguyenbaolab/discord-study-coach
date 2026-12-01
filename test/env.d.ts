// Kiểu cho `env` và `exports` của "cloudflare:workers" trong test.
type AppEnv = import("../src/env").Env;

declare namespace Cloudflare {
  interface Env extends AppEnv {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
  interface GlobalProps {
    mainModule: typeof import("../src/index");
  }
}
