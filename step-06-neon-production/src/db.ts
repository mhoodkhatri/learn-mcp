import { Client, types } from "pg";
import { env, waitUntil } from "cloudflare:workers";

// How pg hands two kinds of value to our code:
// - Totals and counts are "bigint" in Postgres, and pg returns those as text. We want numbers.
// - Dates become JavaScript dates, which can shift by a day between time zones. We keep '2026-11-28' as it is.
types.setTypeParser(types.builtins.INT8, Number);
types.setTypeParser(types.builtins.DATE, (value) => value);

/**
 * Opens a connection to the business database, runs `work` in one transaction, and always closes the connection.
 * Each request gets its own connection, because a Worker must not share one between requests.
 * That is cheap, because it only reaches Hyperdrive, which keeps the real Neon connections open
 * and lends us one for each transaction.
 */
async function inTransaction<T>(begin: "BEGIN" | "BEGIN READ ONLY", work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: env.HYPERDRIVE.connectionString, connectionTimeoutMillis: 20_000 });

  // If the connection drops, pg emits an "error" event. With no listener, that would crash the request.
  // We log only the message, never the connection string, because it holds a password.
  db.on("error", (error) => console.error("Database connection dropped:", error.message));

  try {
    await db.connect();
    await db.query(begin);
    try {
      const result = await work(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      // Undo everything the work did. If the connection itself is gone, Postgres undoes it for us.
      await db.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    // Runs whether the work succeeded or failed. waitUntil closes the connection in the
    // background, so the user doesn't wait for it.
    waitUntil(db.end().catch((error: Error) => console.error("Could not close the connection:", error.message)));
  }
}

/** For tools that only answer questions. Postgres itself refuses any write, even if a query had a mistake. */
export const readFromDb = <T>(work: (db: Client) => Promise<T>) => inTransaction("BEGIN READ ONLY", work);

/** For tools that save something. All of the work is saved, or none of it. */
export const writeToDb = <T>(work: (db: Client) => Promise<T>) => inTransaction("BEGIN", work);
