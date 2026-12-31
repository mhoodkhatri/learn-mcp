// Runs in Node, once before and once after the whole test run (Vitest calls it a global setup).
// It makes two brand new, empty databases on the Neon test branch (the shared one, and one that plays the
// retailer's own), applies our migrations to both, and deletes them at the end. It never changes a database that already existed.
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { Client, escapeLiteral } from "pg";
import { migrateEach, withDatabase } from "../scripts/migrate-all.ts";
import { applyMigrations, directUrl } from "../scripts/migrate.ts";
import { wasCutOff } from "./was-cut-off.ts";

/** Logs in, and tries up to 3 times if the connection is cut or too slow. Safe to repeat, because no SQL has run yet. */
const connect = async (connectionString: string, triesLeft = 2): Promise<Client> => {
  const db = new Client({ connectionString, connectionTimeoutMillis: 20_000 });
  db.on("error", (error) => console.error("Test database connection dropped:", error.message));
  try {
    await db.connect();
    return db;
  } catch (error) {
    if (triesLeft === 0 || !wasCutOff(error)) throw error;
    return connect(connectionString, triesLeft - 1);
  }
};

/** Whether this login works. Any problem except a refused password is passed on. */
const canLogIn = async (connectionString: string) => {
  try {
    await (await connect(connectionString)).end();
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === "28P01") return false; // Postgres's code for a wrong password
    throw error;
  }
};

export default async function setup() {
  const branchUrl = process.env.NEON_TEST_BRANCH_URL;
  const testUrl = process.env.TEST_DATABASE_URL;
  const connectorUrl = process.env.TEST_CONNECTOR_URL;
  const retailerUrl = process.env.TEST_RETAILER_URL;
  // Not set up yet: say so and carry on. The database tests then fail, so this can't go unnoticed.
  if (!branchUrl || !testUrl || !connectorUrl || !retailerUrl) {
    console.warn("\nNo Neon test branch: paste its connection string into .dev.vars.neon-test. The database tests will fail until then.\n");
    return;
  }

  // Our own generated names (see vitest.config.ts), never outside input, so they are safe inside the SQL.
  const names = [testUrl, retailerUrl].map((url) => new URL(url).pathname.slice(1));
  // Each job opens its own short connection. One left waiting through the whole run can drop, and then the cleanup fails.
  const onBranch = async (work: (branch: Client) => Promise<unknown>) => {
    const branch = await connect(directUrl(branchUrl));
    try {
      await work(branch);
    } finally {
      await branch.end();
    }
  };
  const removeDatabases = () =>
    onBranch(async (branch) => {
      for (const name of names) await branch.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    });

  await onBranch(async (branch) => {
    // Remove databases that a broken run left behind. The name holds the time it was made; an hour is far longer than a run.
    const { rows } = await branch.query<{ datname: string }>("SELECT datname FROM pg_database WHERE datname ~ '^learn_mcp_test_[0-9]+(_retailer)?$'");
    for (const { datname } of rows) {
      const madeAt = Number.parseInt(datname.replace("learn_mcp_test_", ""), 10);
      if (Date.now() - madeAt > 60 * 60 * 1000) await branch.query(`DROP DATABASE IF EXISTS ${datname} WITH (FORCE)`);
    }
    for (const name of names) await branch.query(`CREATE DATABASE ${name}`);
  });

  try {
    // The role belongs to the whole branch, so two runs at once could trip over each other while making it.
    // This lock makes the second run wait. It is freed when the connection closes.
    await onBranch(async (branch) => {
      await branch.query("SELECT pg_advisory_lock(hashtext('sales_connector'))");
      const db = await connect(testUrl);
      try {
        // The same function as `npm run migrate:all`, so every test run also tries it on two real databases.
        const folder = join(import.meta.dirname, "..", "db", "migrations");
        const results = await migrateEach([testUrl, retailerUrl], (url) => withDatabase(url, (each) => applyMigrations(each, folder)));
        const failed = results.find((result) => !result.ok);
        if (failed) throw new Error(failed.note); // never the address: it holds a password
        // The password stays the same on this branch, so normally the login already works. Setting it again
        // each time would make Neon refuse logins for a moment, also in a test run beside this one.
        if (!(await canLogIn(connectorUrl))) {
          const password = decodeURIComponent(new URL(connectorUrl).password);
          await db.query(`ALTER ROLE sales_connector PASSWORD ${escapeLiteral(password)}`);
          for (let tries = 0; tries < 15 && !(await canLogIn(connectorUrl)); tries++) await setTimeout(1000);
        }
      } finally {
        await db.end();
      }
    });
  } catch (error) {
    await removeDatabases();
    throw error;
  }
  return removeDatabases;
}
