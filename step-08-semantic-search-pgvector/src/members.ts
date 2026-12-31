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

export const myCompanySchema = z.object({
  name: z.string(),
  role: z.enum(["admin", "member"]).describe("The user's role in this company"),
  connected: z.boolean().describe("true for the one company this connection works in"),
});

/** The companies the caller belongs to, for the verified user only. It gives names, not IDs, because no tool accepts an ID. */
export async function listMyCompanies(tenant: Pick<TenantContext, "orgId" | "userId">): Promise<z.infer<typeof myCompanySchema>[]> {
  const { results } = await env.AUTH_DB.prepare(
    `SELECT o.id AS id, o.name AS name, m.role AS role
       FROM member m JOIN organization o ON o.id = m.organizationId
      WHERE m.userId = ?
      ORDER BY o.name, o.id`,
  )
    .bind(tenant.userId)
    .all<{ id: string; name: string; role: string }>();
  return results.map((row) => ({ name: row.name, role: row.role === "admin" ? "admin" : "member", connected: row.id === tenant.orgId }));
}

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
