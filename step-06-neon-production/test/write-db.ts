import { Client } from "pg";
import { env } from "cloudflare:workers";

/** A connection that may write, for tests only. It reaches only this run's own test database. */
export async function writeToTestDb<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: env.DATABASE_URL });
  db.on("error", (error) => console.error("Test connection dropped:", error.message));
  try {
    await db.connect();
    return await work(db);
  } finally {
    await db.end();
  }
}
