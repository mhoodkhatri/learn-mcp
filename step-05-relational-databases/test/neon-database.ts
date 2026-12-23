// Runs in Node, once before and once after the whole test run (Vitest calls it a global setup).
// It makes a brand new, empty database on the Neon test branch, applies our migrations to it,
// and deletes it at the end. It never changes a database that already existed.
import { join } from "node:path";
import { Client } from "pg";
import { applyMigrations, directUrl } from "../scripts/migrate.ts";

const connect = async (connectionString: string) => {
  const db = new Client({ connectionString });
  db.on("error", (error) => console.error("Test database connection dropped:", error.message));
  await db.connect();
  return db;
};

export default async function setup() {
  const branchUrl = process.env.NEON_TEST_BRANCH_URL;
  const testUrl = process.env.TEST_DATABASE_URL;
  // Not set up yet: say so and carry on. The database tests then fail, so this can't go unnoticed.
  if (!branchUrl || !testUrl) {
    console.warn("\nNo Neon test branch: paste its connection string into .dev.vars.neon-test. The database tests will fail until then.\n");
    return;
  }

  // Our own generated name (see vitest.config.ts), never outside input, so it is safe inside the SQL.
  const name = new URL(testUrl).pathname.slice(1);
  const branch = await connect(directUrl(branchUrl));
  await branch.query(`CREATE DATABASE ${name}`);

  const removeDatabase = async () => {
    await branch.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await branch.end();
  };

  try {
    const db = await connect(testUrl);
    try {
      await applyMigrations(db, join(import.meta.dirname, "..", "db", "migrations"));
    } finally {
      await db.end();
    }
  } catch (error) {
    await removeDatabase();
    throw error;
  }
  return removeDatabase;
}
