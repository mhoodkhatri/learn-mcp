import { createHmac } from "node:crypto";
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
// If there is no test branch, this address leads nowhere, so a test can never fall back to your dev branch.
let connectorUrl = "postgres://nobody:nothing@localhost:1/none";
// The same two addresses for a second test database, which plays the retailer's own.
let retailerUrl = "";
let retailerConnectorUrl = connectorUrl;
if (branchUrl?.startsWith("postgres")) {
  const url = new URL(directUrl(branchUrl));
  url.pathname = `/learn_mcp_test_${Date.now()}`;
  testUrl = url.href;
  // The same database, but logged in as the server's role. Its test password is worked out from the owner's
  // secret string, so there is nothing more to paste, and test runs side by side agree on it.
  url.username = "sales_connector";
  url.password = `Aa1!${createHmac("sha256", branchUrl).update("sales_connector").digest("hex")}`;
  connectorUrl = url.href;
  const inRetailer = (address: string) => address.replace(/(learn_mcp_test_\d+)/, "$1_retailer");
  retailerUrl = inRetailer(testUrl);
  retailerConnectorUrl = inRetailer(connectorUrl);
  // How the global setup, which runs in this same process, learns both addresses.
  process.env.NEON_TEST_BRANCH_URL = branchUrl;
  process.env.TEST_DATABASE_URL = testUrl;
  process.env.TEST_CONNECTOR_URL = connectorUrl;
  process.env.TEST_RETAILER_URL = retailerUrl;
}
// Where the two HYPERDRIVE bindings lead in this run. A value set here wins over the one in .env.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = connectorUrl;
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_RETAILER = retailerConnectorUrl;

// Runs the tests inside the real Workers runtime, using the same config we deploy with.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      // Never reach Cloudflare's real AI from a test: no login needed, no cost, and the same result every time.
      remoteBindings: false,
      miniflare: {
        bindings: {
          // The tests get an empty local copy of the sign-in database. We read our migration files here,
          // in Node, and hand them to the tests, which apply them before they start (test/setup.ts).
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          // Only tests get the owner's string, to prepare data and look at everything (test/owner-db.ts).
          TEST_OWNER_URL: testUrl,
          TEST_RETAILER_OWNER_URL: retailerUrl,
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
