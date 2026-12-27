import { env } from "cloudflare:workers";
import { z } from "zod";
import type { TenantContext } from "./tenant.ts";

export const memberSchema = z.object({
  name: z.string(),
  email: z.string(),
  role: z.enum(["admin", "member"]),
  joinedAt: z.string(),
});
export type Member = z.infer<typeof memberSchema>;

/**
 * The people in one company, read from the sign-in database.
 * It takes the verified tenant, not a loose company ID, so it can only ever list the caller's own company.
 * D1 has no row-level security: this WHERE is the only thing that keeps companies apart here.
 */
export async function listCompanyMembers(tenant: Pick<TenantContext, "orgId">): Promise<Member[]> {
  const { results } = await env.AUTH_DB.prepare(
    `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
       FROM member m JOIN user u ON u.id = m.userId
      WHERE m.organizationId = ?
      ORDER BY m.createdAt`,
  )
    .bind(tenant.orgId)
    .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
  return results.map((row) => ({
    name: row.name,
    email: row.email,
    role: row.role === "admin" ? "admin" : "member",
    // D1 may hand dates back as text or as a number, depending on how they were saved.
    joinedAt: new Date(row.joinedAt).toISOString(),
  }));
}
