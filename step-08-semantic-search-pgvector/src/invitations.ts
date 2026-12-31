import { env } from "cloudflare:workers";
import { z } from "zod";
import { auth, INVITATION_SECONDS } from "./auth.ts";
import type { TenantContext } from "./tenant.ts";

/** Something the admin can understand and act on, such as "they are already a member". */
export class MemberProblem extends Error {}

/** The same error without any email address in its text, so our logs never hold one. */
export const withoutEmails = (error: unknown) => new Error(String((error as Error).message).replace(/[^\s"'<>(),;]+@[^\s"'<>(),;]+/g, "[email]"));

// An email address, never an ID. strict: an unknown field, such as a company ID, is refused.
export const inviteInput = z
  .object({
    email: z.email().max(254).describe("The person's email address, exactly as the user gave it"),
    role: z.enum(["admin", "member"]).default("member").describe("member unless the user clearly asks for an admin. An admin can change settings, and invite and remove people."),
  })
  .strict();
export const inviteOutput = z.object({ email: z.string(), role: z.enum(["admin", "member"]), expires_at: z.string(), next_steps: z.string() });

export const removeInput = z.object({ email: z.email().max(254).describe("The member's email address. If the user gave only a name, find it with list_company_members first.") }).strict();
export const removeOutput = z.object({ removed: z.string(), email: z.string() });

/** One person in the caller's own company. Better Auth stores addresses in small letters. */
function findMember(tenant: Pick<TenantContext, "orgId">, email: string) {
  return env.AUTH_DB.prepare("SELECT u.id AS userId, u.name AS name FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ? AND u.email = ?")
    .bind(tenant.orgId, email)
    .first<{ userId: string; name: string }>();
}

/** Saves an invitation to the caller's own company. The tool has already checked that the caller is an admin. */
export async function inviteMember(tenant: TenantContext, input: z.infer<typeof inviteInput>): Promise<z.infer<typeof inviteOutput>> {
  const email = input.email.toLowerCase();
  if (await findMember(tenant, email)) throw new MemberProblem("This person is already a member of the company.");

  // Better Auth's own database layer, so the row has exactly the ID and dates that its accept endpoint expects.
  const { adapter } = await auth.$context;
  const pending = await adapter.findMany<{ expiresAt: Date }>({
    model: "invitation",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "email", value: email },
      { field: "status", value: "pending" },
    ],
  });
  if (pending.some((invitation) => invitation.expiresAt > new Date())) throw new MemberProblem("This person already has an invitation that is still open.");

  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITATION_SECONDS * 1000);
  await adapter.create({
    model: "invitation",
    data: { organizationId: tenant.orgId, inviterId: tenant.userId, email, role: input.role, status: "pending", createdAt: now, expiresAt },
  });
  return {
    email,
    role: input.role,
    expires_at: expiresAt.toISOString(),
    next_steps: `No email was sent, so the user must tell this person themselves. The person opens ${env.BETTER_AUTH_URL}/invitations, signs in or creates an account with this same address, and accepts. Stockroom must first confirm by hand that the address is theirs.`,
  };
}

/** Removes someone from the caller's own company. Their next call is refused, because membership is checked on every request. */
export async function removeMember(tenant: TenantContext, input: z.infer<typeof removeInput>): Promise<z.infer<typeof removeOutput>> {
  const email = input.email.toLowerCase();
  const member = await findMember(tenant, email);
  if (!member) throw new MemberProblem("Nobody with this email address is a member of the company.");
  if (member.userId === tenant.userId) throw new MemberProblem("You can't remove yourself. Another admin can remove you.");

  // The check and the delete are one statement, so nothing can happen between them. If two admins remove each
  // other at the same moment, the first one wins and the second is no longer an admin, so one admin always stays.
  const [removed] = await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `DELETE FROM member WHERE organizationId = ?1 AND userId = ?2
          AND EXISTS (SELECT 1 FROM member WHERE organizationId = ?1 AND userId = ?3 AND role = 'admin')`,
    ).bind(tenant.orgId, member.userId, tenant.userId),
    // Close any invitation they still have here, so they can't use it to come straight back.
    env.AUTH_DB.prepare(
      `UPDATE invitation SET status = 'canceled' WHERE organizationId = ?1 AND email = ?3 AND status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM member WHERE organizationId = ?1 AND userId = ?2)`,
    ).bind(tenant.orgId, member.userId, email),
  ]);
  if (removed.meta.changes === 0) throw new MemberProblem("Someone else changed the members at the same moment. Use list_company_members to see who is in the company now.");
  return { removed: member.name, email };
}
