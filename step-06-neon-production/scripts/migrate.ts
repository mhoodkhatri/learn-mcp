// Applies the numbered SQL files in db/migrations/ in order, and records which ones ran.
// Run it with `npm run migrate` (your dev branch) or `npm run migrate:step` (the step-06 branch).
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";

/**
 * Migrations need a direct connection. Neon's pooled address has "-pooler" in its host name,
 * so removing it gives the direct one, and you only ever copy one connection string.
 */
export function directUrl(connectionString: string): string {
  const url = new URL(connectionString);
  url.hostname = url.hostname.replace("-pooler.", ".");
  return url.href;
}

/** Applies every migration that hasn't run on this database yet, and returns their names. */
export async function applyMigrations(db: Client, folder: string): Promise<string[]> {
  // The runner's own table: one row per file that has run. `name` is its primary key,
  // so Postgres itself refuses to record the same file twice.
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  const { rows } = await db.query<{ name: string; checksum: string }>("SELECT name, checksum FROM schema_migrations");
  const alreadyRun = new Map(rows.map((row) => [row.name, row.checksum]));

  // Names start with three digits, so sorting them by name puts them in order.
  const files = (await readdir(folder)).filter((file) => file.endsWith(".sql")).sort();
  const applied: string[] = [];

  for (const file of files) {
    if (!/^\d{3}_[a-z0-9_]+\.sql$/.test(file)) {
      throw new Error(`${file} is badly named. Use three digits, then a name, for example 001_flat_sales.sql.`);
    }
    // Windows and Linux end lines differently; treat them the same, so the checksum matches everywhere.
    const sql = (await readFile(join(folder, file), "utf8")).replaceAll("\r\n", "\n");
    const checksum = createHash("sha256").update(sql).digest("hex");

    if (alreadyRun.has(file)) {
      if (alreadyRun.get(file) !== checksum) {
        throw new Error(`${file} was edited after it ran on this database. Undo the edit and add a new numbered file instead.`);
      }
      continue;
    }

    // The file and its record are saved together or not at all, so a failed file leaves nothing half done.
    try {
      await db.query("BEGIN");
      await db.query(sql);
      await db.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [file, checksum]);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw new Error(`${file} failed, and nothing from it was kept: ${(error as Error).message}`);
    }
    applied.push(file);
  }
  return applied;
}

// Only when this file is run directly (npm run migrate), not when the tests import it.
if (import.meta.main) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString?.startsWith("postgres")) {
    console.error("DATABASE_URL is not set yet. Paste your Neon connection string into the file named in this npm script.");
    process.exit(1);
  }
  const db = new Client({ connectionString: directUrl(connectionString) });
  db.on("error", (error) => console.error("Database connection dropped:", error.message));
  try {
    await db.connect();
    const applied = await applyMigrations(db, join(import.meta.dirname, "..", "db", "migrations"));
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Nothing to apply. This database is up to date.");
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
