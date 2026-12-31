// Applies our migrations to the shared database and to every dedicated one, so they always have the same design.
// Run it with `npm run migrate:all` (dev databases) or `npm run migrate:all:step` (the live ones).
import { join } from "node:path";
import { Client } from "pg";
import { SHARED_BINDING } from "../src/databases.ts";
import { applyMigrations, directUrl } from "./migrate.ts";

/** The owner string for a connection: HYPERDRIVE is in DATABASE_URL, HYPERDRIVE_RETAILER in DATABASE_URL_RETAILER. */
export const urlNameFor = (binding: string) => binding.replace(SHARED_BINDING, "DATABASE_URL");

export type Result = { database: string; ok: boolean; note: string };

/** Migrates each database in turn. One that fails doesn't stop the others, and the result says which ones did. */
export async function migrateEach(databases: string[], migrate: (database: string) => Promise<string[]>): Promise<Result[]> {
  const results: Result[] = [];
  for (const database of databases) {
    try {
      const applied = await migrate(database);
      results.push({ database, ok: true, note: applied.length ? `Applied: ${applied.join(", ")}` : "Up to date" });
    } catch (error) {
      results.push({ database, ok: false, note: (error as Error).message });
    }
  }
  return results;
}

/** Databases that a company uses but that we have no owner string for. They would silently fall behind. */
export const forgotten = (bindings: string[], databases: string[]): Result[] =>
  bindings
    .map(urlNameFor)
    .filter((name) => !databases.includes(name))
    .map((database) => ({ database, ok: false, note: "A company uses this database, but its owner string is not in the file" }));

/** Opens a short connection to one database, and always closes it. */
export async function withDatabase<T>(connectionString: string, work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: directUrl(connectionString) });
  db.on("error", (error) => console.error("Database connection dropped:", error.message));
  try {
    await db.connect();
    return await work(db);
  } finally {
    await db.end();
  }
}

// Only when this file is run directly, not when the tests import it.
if (import.meta.main) {
  const urls = Object.fromEntries(Object.entries(process.env).filter(([name, url]) => /^DATABASE_URL(_[A-Z0-9_]+)?$/.test(name) && url?.startsWith("postgres"))) as Record<string, string>;
  if (!urls.DATABASE_URL) {
    console.error("DATABASE_URL is not set yet. Paste your Neon connection string into the file named in this npm script.");
    process.exit(1);
  }
  const names = Object.keys(urls).sort(); // DATABASE_URL, the shared one, sorts first
  const folder = join(import.meta.dirname, "..", "db", "migrations");
  const results = await migrateEach(names, (name) => withDatabase(urls[name], (db) => applyMigrations(db, folder)));
  if (results[0].ok) {
    const { rows } = await withDatabase(urls.DATABASE_URL, (db) => db.query<{ binding: string }>("SELECT DISTINCT binding FROM tenants"));
    results.push(...forgotten(rows.map((row) => row.binding), names));
  }
  console.table(results);
  if (results.some((result) => !result.ok)) {
    console.error("Not every database is up to date. Fix the problem and run this again: files that already ran are skipped.");
    process.exitCode = 1;
  }
}
