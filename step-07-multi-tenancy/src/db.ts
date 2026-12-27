import { Client, DatabaseError, types } from "pg";
import { env, waitUntil } from "cloudflare:workers";

// How pg hands two kinds of value to our code:
// - Totals and counts are "bigint" in Postgres, and pg returns those as text. We want numbers.
// - Dates become JavaScript dates, which can shift by a day between time zones. We keep '2026-11-28' as it is.
types.setTypeParser(types.builtins.INT8, Number);
types.setTypeParser(types.builtins.DATE, (value) => value);

type Mode = "READ ONLY" | "READ WRITE";

/**
 * Runs `work` in one transaction, for one company. The company is written into app.tenant_id, which the
 * row-level security policies compare every row with. The `true` means "for this transaction only", so nothing
 * is left on the connection for the next company that borrows it from Hyperdrive.
 */
export async function inTenantTransaction<T>(db: Client, orgId: string, work: (db: Client) => Promise<T>, mode: Mode = "READ ONLY"): Promise<T> {
  await db.query(`BEGIN ${mode}`);
  try {
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    // Undo everything the work did. If the connection itself is gone, Postgres undoes it for us.
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

/**
 * The only way to the business database. `ctx` is the verified caller (see caller.ts), so the company comes
 * from the token, never from a tool's input. Read-only unless a tool asks for "READ WRITE", and then
 * all of its work is saved, or none of it.
 *
 * Each request gets its own connection, because a Worker must not share one between requests. That is cheap,
 * because it only reaches Hyperdrive, which keeps the real Neon connections open and lends us one per transaction.
 */
export async function forTenant<T>(ctx: { orgId: string }, work: (db: Client) => Promise<T>, mode: Mode = "READ ONLY"): Promise<T> {
  const db = new Client({ connectionString: env.HYPERDRIVE.connectionString, connectionTimeoutMillis: 20_000 });

  // If the connection drops, pg emits an "error" event. With no listener, that would crash the request.
  // We log only the message, never the connection string, because it holds a password.
  db.on("error", (error) => console.error("Database connection dropped:", error.message));

  try {
    await db.connect();
    return await inTenantTransaction(db, ctx.orgId, work, mode);
  } finally {
    // Runs whether the work succeeded or failed. waitUntil closes the connection in the
    // background, so the user doesn't wait for it.
    waitUntil(db.end().catch((error: Error) => console.error("Could not close the connection:", error.message)));
  }
}

/** What may go in our logs about a failed query. Postgres's own messages can quote a value from a row, so only its error code does. */
export const safeReason = (error: unknown) => (error instanceof DatabaseError ? `Postgres error ${error.code}` : (error as Error).message);
