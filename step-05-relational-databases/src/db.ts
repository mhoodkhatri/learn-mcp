import { Client } from "pg";
import { env, waitUntil } from "cloudflare:workers";

/**
 * Opens a connection to the business database (Neon), runs `work`, and always closes the connection.
 * Each request gets its own connection, because a Worker must not share one between requests.
 *
 * The transaction is READ ONLY: this step's tools only answer questions, so Postgres itself
 * refuses any INSERT, UPDATE or DELETE, even if one of our queries had a mistake.
 */
export async function readFromDb<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 20_000 });

  // If the connection drops, pg emits an "error" event. With no listener, that would crash the request.
  // We log only the message, never the connection string, because that holds the password.
  db.on("error", (error) => console.error("Database connection dropped:", error.message));

  try {
    await db.connect();
    await db.query("BEGIN READ ONLY");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } finally {
    // Runs whether the work succeeded or failed. waitUntil closes the connection in the
    // background, so the user doesn't wait for it. An unfinished transaction is rolled back.
    waitUntil(db.end().catch((error: Error) => console.error("Could not close the connection:", error.message)));
  }
}
