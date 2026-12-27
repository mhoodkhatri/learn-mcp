import { findMembership, type Role } from "./auth.ts";

/**
 * Who is calling, for one request. Tools get this from the server, never from their inputs.
 *
 * - userId and orgId come from the access token, which Better Auth signed and requireMcpAuth verified.
 * - role is looked up in the database on every request, not stored in the token, so if an admin
 *   removes or demotes someone, it takes effect on their very next call.
 */
export interface Caller {
  userId: string;
  orgId: string;
  role: Role;
  /** The app the person connected (Claude, ChatGPT, the Inspector...). */
  clientId: string;
}

/** The verified token's contents (its "claims") that we use. */
interface AccessTokenClaims {
  sub?: unknown;
  org_id?: unknown;
  azp?: unknown;
}

export type ResolveCallerResult = { ok: true; caller: Caller } | { ok: false; reason: string };

export async function resolveCaller(claims: AccessTokenClaims): Promise<ResolveCallerResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : null;
  const orgId = typeof claims.org_id === "string" ? claims.org_id : null;
  const clientId = typeof claims.azp === "string" ? claims.azp : null;
  if (!userId || !orgId || !clientId) {
    return { ok: false, reason: "This token does not say which user and company it is for. Connect the server again." };
  }

  const membership = await findMembership(userId, orgId);
  if (!membership) {
    return { ok: false, reason: "You are no longer a member of the company you connected with. Connect again and choose a company you belong to." };
  }
  return { ok: true, caller: { userId, orgId, role: membership.role, clientId } };
}
