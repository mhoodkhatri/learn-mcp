import { findMembership, type Role } from "./auth.ts";
import { findRoute, logProblem } from "./db.ts";

/**
 * Which database a company's sales data lives in. "shared": the shared tables, kept apart by row-level
 * security. "dedicated": a database of its own (see TENANCY.md in step 07).
 */
export type Tier = "shared" | "dedicated";

/**
 * Who is calling and for which company, worked out once per request. Every tool gets this from the server,
 * never from its inputs.
 *
 * - orgId and userId come from the access token, which Better Auth signed and requireMcpAuth verified.
 * - role is looked up in the database on every request, not stored in the token, so if an admin
 *   removes or demotes someone, it takes effect on their very next call.
 * - tier and binding come from our own tenants table. Only the router in db.ts uses them.
 */
export interface TenantContext {
  readonly orgId: string;
  readonly userId: string;
  readonly role: Role;
  readonly tier: Tier;
  /** The name of the connection to the company's database, such as HYPERDRIVE. */
  readonly binding: string;
  /** A new ID for each request, made here, so log lines about the same call can be found together. */
  readonly requestId: string;
}

/** The verified token's contents (its "claims") that we use. */
interface AccessTokenClaims {
  sub?: unknown;
  org_id?: unknown;
  azp?: unknown;
}

/** clientId is the app the person connected (Claude, ChatGPT, the Inspector...). Only the MCP library needs it. */
export type ResolveTenantResult = { ok: true; tenant: TenantContext; clientId: string } | { ok: false; status: 403 | 503; reason: string };

/** The only place that decides which company a request is for. */
export async function resolveTenant(claims: AccessTokenClaims): Promise<ResolveTenantResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : null;
  const orgId = typeof claims.org_id === "string" ? claims.org_id : null;
  const clientId = typeof claims.azp === "string" ? claims.azp : null;
  if (!userId || !orgId || !clientId) {
    return { ok: false, status: 403, reason: "This token does not say which user and company it is for. Connect the server again." };
  }

  const membership = await findMembership(userId, orgId);
  if (!membership) {
    return { ok: false, status: 403, reason: "You are no longer a member of the company you connected with. Connect again and choose a company you belong to." };
  }

  const who = { orgId, userId, requestId: crypto.randomUUID() };
  try {
    const { tier, binding } = await findRoute(who);
    return { ok: true, tenant: { ...who, role: membership.role, tier, binding }, clientId };
  } catch (error) {
    // We don't know where this company's data is, so we refuse. Treating it as shared would be a guess.
    logProblem(who, "Looking up the company's database failed", error);
    return { ok: false, status: 503, reason: "The server could not look up your company just now. Wait a few seconds and try again." };
  }
}

/** A Workers KV key that starts with the company: tenantKey(tenant, "settings") is "org:<orgId>:settings". */
export function tenantKey(tenant: Pick<TenantContext, "orgId">, ...parts: [string, ...string[]]): string {
  // ":" separates the parts, so a part that is empty or holds one could make two different things share a key.
  if (parts.some((part) => part === "" || part.includes(":"))) throw new Error("A key part can't be empty or contain a colon");
  return ["org", tenant.orgId, ...parts].join(":");
}

/** The name of this person's own Durable Object in this company. The same person in another company gets another object. */
export function tenantObjectName(tenant: Pick<TenantContext, "orgId" | "userId">): string {
  return tenantKey(tenant, "user", tenant.userId);
}

/**
 * What every queue message, Workflow run, task and event must carry. It has no role or tier on purpose:
 * the work may run much later, so whoever handles it looks those up again.
 */
export type TenantEnvelope = Pick<TenantContext, "orgId" | "userId" | "requestId">;
