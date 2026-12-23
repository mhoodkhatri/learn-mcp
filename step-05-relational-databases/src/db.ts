import { Client, types } from "pg";
import { env, waitUntil } from "cloudflare:workers";

// How pg hands two kinds of value to our code:
// - Totals and counts are "bigint" in Postgres, and pg returns those as text. We want numbers.
// - Dates become JavaScript dates, which can shift by a day between time zones. We keep '2026-11-28' as it is.
types.setTypeParser(types.builtins.INT8, Number);
types.setTypeParser(types.builtins.DATE, (value) => value);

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
