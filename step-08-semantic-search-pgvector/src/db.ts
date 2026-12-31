import { Client, DatabaseError, types } from "pg";
import { env, waitUntil } from "cloudflare:workers";
import { DEDICATED_BINDINGS, SHARED_BINDING } from "./databases.ts";
import type { TenantContext, TenantEnvelope, Tier } from "./tenant.ts";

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

/** Which database a company is in: its tier, and the name of the connection that leads there. */
export interface Route {
  tier: Tier;
  binding: string;
}

/**
 * The tenant router: the only place that turns a company's tier into a database. It never guesses. A dedicated
 * company whose connection is missing gets an error, because falling back to the shared database would show the
 * wrong data, and save new orders in the wrong place.
 */
function connectionStringFor({ tier, binding }: Route): string {
  const allowed = tier === "shared" ? [SHARED_BINDING] : DEDICATED_BINDINGS;
  const hyperdrive = allowed.includes(binding) ? (env as unknown as Record<string, Hyperdrive | undefined>)[binding] : undefined;
  if (!hyperdrive) throw new Error(`No ${tier} database connection is named ${binding}`);
  return hyperdrive.connectionString;
}

/** Looks up a company's row in the tenants table, which is always in the shared database. No row means shared. */
export async function findRoute(who: TenantEnvelope): Promise<Route> {
  const shared: Route = { tier: "shared", binding: SHARED_BINDING };
  const { rows } = await runIn(shared, who, (db) => db.query<Route>("SELECT tier, binding FROM tenants WHERE org_id = $1", [who.orgId]), "READ ONLY");
  return rows[0] ?? shared;
}

/**
 * The only way to the business database. `tenant` is the verified context (see tenant.ts), so the company comes
 * from the token, never from a tool's input. Read-only unless a tool asks for "READ WRITE", and then
 * all of its work is saved, or none of it. The tool never learns which database it got.
 */
export const forTenant = <T>(tenant: TenantContext, work: (db: Client) => Promise<T>, mode: Mode = "READ ONLY"): Promise<T> => runIn(tenant, tenant, work, mode);

/**
 * Opens the database that `route` leads to, and does the work there as the company in `who`. Row-level security
 * is on in every database, also a dedicated one.
 *
 * Each call gets its own connection, because a Worker must not share one between requests. That is cheap,
 * because it only reaches Hyperdrive, which keeps the real Neon connections open and lends us one per transaction.
 */
async function runIn<T>(route: Route, who: TenantEnvelope, work: (db: Client) => Promise<T>, mode: Mode): Promise<T> {
  const db = new Client({ connectionString: connectionStringFor(route), connectionTimeoutMillis: 20_000 });

  // If the connection drops, pg emits an "error" event. With no listener, that would crash the request.
  db.on("error", (error) => logProblem(who, "Database connection dropped", error));

  try {
    await db.connect();
    return await inTenantTransaction(db, who.orgId, work, mode);
  } finally {
    // Runs whether the work succeeded or failed. waitUntil closes the connection in the
    // background, so the user doesn't wait for it.
    waitUntil(db.end().catch((error: unknown) => logProblem(who, "Could not close the connection", error)));
  }
}

/** What may go in our logs about a failed query. Postgres's own messages can quote a value from a row, so only its error code does. */
const safeReason = (error: unknown) => (error instanceof DatabaseError ? `Postgres error ${error.code}` : (error as Error).message);

/**
 * Writes one line to our logs about something that went wrong: what, why, and for which company, person and
 * request. Never add a row, a tool's input, a token or a connection string here.
 */
export function logProblem({ orgId, userId, requestId }: TenantEnvelope, problem: string, error: unknown): void {
  console.error(JSON.stringify({ problem, reason: safeReason(error), orgId, userId, requestId }));
}
