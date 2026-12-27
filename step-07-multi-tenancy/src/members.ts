import { env } from "cloudflare:workers";
import { z } from "zod";

export const memberSchema = z.object({
  name: z.string(),
  email: z.string(),
  role: z.enum(["admin", "member"]),
  joinedAt: z.string(),
});
export type Member = z.infer<typeof memberSchema>;

/**
 * The people in one company, read from the sign-in database.
 * orgId always comes from the verified caller, so this can only ever list the caller's own company.
 */
export async function listCompanyMembers(orgId: string): Promise<Member[]> {
  const { results } = await env.AUTH_DB.prepare(
    `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
       FROM member m JOIN user u ON u.id = m.userId
      WHERE m.organizationId = ?
      ORDER BY m.createdAt`,
  )
    .bind(orgId)
    .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
  return results.map((row) => ({
    name: row.name,
    email: row.email,
    role: row.role === "admin" ? "admin" : "member",
    // D1 may hand dates back as text or as a number, depending on how they were saved.
    joinedAt: new Date(row.joinedAt).toISOString(),
  }));
}
