import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { directUrl } from "./scripts/migrate.ts";

// The Neon test branch's connection string lives in its own git-ignored file. Each run gets a new
// database on that branch, named after the current time; test/neon-database.ts creates and deletes it.
const file = ".dev.vars.neon-test";
const branchUrl = existsSync(file) ? parseEnv(readFileSync(file, "utf8")).NEON_TEST_BRANCH_URL : undefined;
let testUrl = "";
if (branchUrl?.startsWith("postgres")) {
  const url = new URL(directUrl(branchUrl));
  url.pathname = `/learn_mcp_test_${Date.now()}`;
  testUrl = url.href;
  // How the global setup, which runs in this same process, learns both addresses.
  process.env.NEON_TEST_BRANCH_URL = branchUrl;
  process.env.TEST_DATABASE_URL = testUrl;
}

// Runs the tests inside the real Workers runtime, using the same config we deploy with.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      miniflare: {
        bindings: {
          // The tests get an empty local copy of the sign-in database. We read our migration files here,
          // in Node, and hand them to the tests, which apply them before they start (test/setup.ts).
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          // Replaces the value from .dev.vars, so a test can never reach your dev branch.
          DATABASE_URL: testUrl,
        },
      },
    })),
  ],
  test: {
    globalSetup: ["./test/neon-database.ts"],
    setupFiles: ["./test/setup.ts"],
    // Much more than the 5-second default: the first test also starts the Worker, and the database tests
    // connect to Neon over the internet, which can take over 10 seconds on a slow network.
    testTimeout: 60_000,
  },
});
