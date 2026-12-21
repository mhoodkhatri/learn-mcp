import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime, using the same config we deploy with.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      // The tests get an empty local copy of the sign-in database. We read our migration files here,
      // in Node, and hand them to the tests, which apply them before they start (test/setup.ts).
      miniflare: { bindings: { TEST_MIGRATIONS: await readD1Migrations("./migrations") } },
    })),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
    // The first test also starts the Worker, which now loads Better Auth, so allow more than the 5-second default.
    testTimeout: 30_000,
  },
});
