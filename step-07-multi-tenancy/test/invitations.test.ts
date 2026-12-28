import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vitest";
import { type Query, verifyEmail } from "../scripts/verify-email.ts";
import { MemberProblem, removeMember } from "../src/invitations.ts";
import { Browser, callToolAs, signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { tenantFor } from "./tenant-for.ts";

// Three people, each the admin of their own company. Nobody's address is verified yet, as in real life.
let ayesha: TestUser;
let bilal: TestUser;
let sana: TestUser;
beforeAll(async () => {
  [ayesha, bilal, sana] = await Promise.all([signUpAndConnect("Ayesha"), signUpAndConnect("Bilal"), signUpAndConnect("Sana")]);
}, 120_000);

const run = (sql: string, ...values: unknown[]) => env.AUTH_DB.prepare(sql).bind(...values).run();
const setVerified = (user: TestUser, verified: boolean) => run("UPDATE user SET emailVerified = ? WHERE id = ?", verified ? 1 : 0, user.userId);
const roleIn = (company: TestUser, user: TestUser) =>
  env.AUTH_DB.prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ?").bind(company.orgId, user.userId).first<string>("role");
const join = (company: TestUser, user: TestUser, role: string) =>
  run("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)", crypto.randomUUID(), company.orgId, user.userId, role, new Date().toISOString());
const leave = (company: TestUser, user: TestUser) => run("DELETE FROM member WHERE organizationId = ? AND userId = ?", company.orgId, user.userId);
const invitations = async (company: TestUser, user: TestUser) =>
  (await env.AUTH_DB.prepare("SELECT id, role, status, expiresAt FROM invitation WHERE organizationId = ? AND email = ? ORDER BY createdAt").bind(company.orgId, user.email).all<{ id: string; role: string; status: string; expiresAt: string }>()).results;

/** Puts an open invitation straight into the database, for tests about accepting. */
async function openInvitation(company: TestUser, user: TestUser, role = "member"): Promise<string> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await run(
    "INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)",
    id, company.orgId, user.email, role, new Date(now + 3_600_000).toISOString(), new Date(now).toISOString(), company.userId,
  );
  return id;
}
/** Accepts through Better Auth's own endpoint, the same one the page's button calls. */
const accept = (user: TestUser, invitationId: string) => user.browser.postJson("/api/auth/organization/accept-invitation", { invitationId });

// ---------- Inviting ----------

it("lets an admin invite by email, for 48 hours, and says that no email was sent", async () => {
  const { data, isError } = await callToolAs(ayesha, "invite_member", { email: bilal.email.toUpperCase() });
  expect(isError).toBe(false);
  expect(data).toMatchObject({ email: bilal.email, role: "member", next_steps: expect.stringContaining("No email was sent") });
  const [saved, ...more] = await invitations(ayesha, bilal);
  expect(more).toEqual([]);
  expect(saved).toMatchObject({ role: "member", status: "pending" });
  const hoursLeft = (Date.parse(saved.expiresAt) - Date.now()) / 3_600_000;
  expect(hoursLeft).toBeGreaterThan(47.9);
  expect(hoursLeft).toBeLessThanOrEqual(48);

  // A second one while the first is open is refused. Once the first has expired, a new one is fine.
  expect(await callToolAs(ayesha, "invite_member", { email: bilal.email })).toMatchObject({ isError: true, text: expect.stringContaining("still open") });
  await run("UPDATE invitation SET expiresAt = ? WHERE id = ?", new Date(Date.now() - 1000).toISOString(), saved.id);
  expect((await callToolAs(ayesha, "invite_member", { email: bilal.email })).isError).toBe(false);
  await run("DELETE FROM invitation WHERE organizationId = ?", ayesha.orgId);
});

it("refuses to invite someone who is already a member, or into another company", async () => {
  expect(await callToolAs(bilal, "invite_member", { email: bilal.email })).toMatchObject({ isError: true, text: expect.stringContaining("already a member") });
  expect((await callToolAs(bilal, "invite_member", { email: sana.email, org_id: ayesha.orgId })).isError).toBe(true);
  expect(await invitations(ayesha, sana)).toEqual([]);
  expect(await invitations(bilal, sana)).toEqual([]);
});

it("refuses both tools to an ordinary member", async () => {
  await run("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?", sana.orgId, sana.userId);
  await join(sana, bilal, "member");
  for (const [tool, email] of [["invite_member", ayesha.email], ["remove_member", bilal.email]]) {
    expect(await callToolAs(sana, tool, { email })).toMatchObject({ isError: true, text: expect.stringContaining("Forbidden (403)") });
  }
  expect(await invitations(sana, ayesha)).toEqual([]);
  expect(await roleIn(sana, bilal)).toBe("member");
  await leave(sana, bilal);
  await run("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?", sana.orgId, sana.userId);
});

// ---------- Accepting ----------

it("lets only the invited person accept, only with a verified address, and only once", async () => {
  await setVerified(bilal, false);
  await setVerified(sana, true);
  const id = await openInvitation(ayesha, bilal);

  expect((await accept(sana, id)).status).toBe(403); // verified, but it isn't her invitation
  expect((await accept(bilal, id)).status).toBe(403); // his invitation, but his address isn't verified
  expect(await roleIn(ayesha, sana)).toBeNull();
  expect(await roleIn(ayesha, bilal)).toBeNull();

  await setVerified(bilal, true);
  expect((await accept(bilal, id)).status).toBe(200); // only the verification changed, so that was the reason
  expect(await roleIn(ayesha, bilal)).toBe("member");

  await leave(ayesha, bilal);
  expect((await accept(bilal, id)).status).toBe(400); // already used
  expect(await roleIn(ayesha, bilal)).toBeNull();
});

it("refuses an expired invitation", async () => {
  await setVerified(bilal, true);
  const id = await openInvitation(ayesha, bilal);
  await run("UPDATE invitation SET expiresAt = ? WHERE id = ?", new Date(Date.now() - 1000).toISOString(), id);
  expect((await accept(bilal, id)).status).toBe(400);
  await run("UPDATE invitation SET expiresAt = ? WHERE id = ?", new Date(Date.now() + 60_000).toISOString(), id);
  expect((await accept(bilal, id)).status).toBe(200); // only the time changed
  await leave(ayesha, bilal);
});

it("refuses an invitation from someone who is no longer an admin, or to a company you are already in", async () => {
  await setVerified(sana, true);
  const id = await openInvitation(bilal, sana, "admin");
  await run("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?", bilal.orgId, bilal.userId);
  expect((await accept(sana, id)).status).toBe(403);
  await run("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?", bilal.orgId, bilal.userId);
  await join(bilal, sana, "member");
  expect((await accept(sana, id)).status).toBe(400);
  expect(await roleIn(bilal, sana)).toBe("member"); // still a member: the invitation didn't make her an admin
  await leave(bilal, sana);
  expect((await accept(sana, id)).status).toBe(200);
  await leave(bilal, sana);
});

it("refuses an accept that another website sends with the person's cookies", async () => {
  await setVerified(bilal, true);
  const id = await openInvitation(ayesha, bilal);
  // The helper's browser always says it is on our own site, so this one pretends to be somewhere else.
  const elsewhere = vi.spyOn(Headers.prototype, "set").mockImplementation(function (this: Headers, name, value) {
    this.delete(name);
    this.append(name, name === "origin" ? "https://evil.example" : value);
  });
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  let status: number;
  try {
    status = (await accept(bilal, id)).status;
  } finally {
    elsewhere.mockRestore();
    quiet.mockRestore();
  }
  expect(status).toBe(403);
  expect(await roleIn(ayesha, bilal)).toBeNull();
  await run("DELETE FROM invitation WHERE id = ?", id);
});

it("nobody can mark their own address as verified while signing up", async () => {
  const email = `sneaky-${crypto.randomUUID().slice(0, 8)}@example.test`;
  await new Browser().postJson("/api/auth/sign-up/email", { name: "Sneaky", email, password: "test-password-1234", emailVerified: true });
  expect(await env.AUTH_DB.prepare("SELECT emailVerified FROM user WHERE email = ?").bind(email).first("emailVerified")).not.toBe(1);
});

// ---------- Better Auth's own endpoints ----------

it.each(["invite-member", "remove-member", "leave", "update-member-role"])("has switched off Better Auth's own %s address", async (name) => {
  const body = { email: sana.email, memberIdOrEmail: bilal.email, organizationId: bilal.orgId, memberId: "x", role: "admin" };
  for (const path of [name, `${name}/`, name.replace("e", "%65"), name.toUpperCase()]) {
    expect((await bilal.browser.postJson(`/api/auth/organization/${path}`, body)).status, path).toBe(404);
  }
});

// ---------- Removing ----------

it("removes a member, whose token stops working on the next call, and closes their open invitation", async () => {
  const omar = await signUpAndConnect("Omar");
  await setVerified(omar, true);
  // Bilal is the admin of Omar's company here, so that Omar's own token is for the company he is removed from.
  await join(omar, bilal, "admin");
  const leftover = await openInvitation(omar, omar);
  expect((await callToolAs(omar, "list_my_companies")).isError).toBe(false);

  await removeMember({ ...tenantFor(omar.orgId, bilal.userId), role: "admin" }, { email: omar.email });
  await expect(callToolAs(omar, "list_my_companies")).rejects.toThrow("answered 403");
  expect((await accept(omar, leftover)).status).toBe(400);
  expect(await roleIn(omar, omar)).toBeNull();
});

it("can't remove someone from another company, and doesn't say that they exist", async () => {
  await join(ayesha, sana, "member");
  const other = await callToolAs(bilal, "remove_member", { email: sana.email });
  const nobody = await callToolAs(bilal, "remove_member", { email: "nobody@example.test" });
  expect(other.isError).toBe(true);
  expect(other.text).toBe(nobody.text);
  expect((await callToolAs(bilal, "remove_member", { email: sana.email, org_id: ayesha.orgId })).isError).toBe(true);
  expect(await roleIn(ayesha, sana)).toBe("member");

  expect((await callToolAs(ayesha, "remove_member", { email: sana.email })).data).toEqual({ removed: "Sana", email: sana.email });
  expect(await roleIn(ayesha, sana)).toBeNull();
  expect(await roleIn(sana, sana)).toBe("admin"); // her own company is untouched
});

it("always leaves one admin: nobody removes themselves, and two admins can't remove each other", async () => {
  expect(await callToolAs(bilal, "remove_member", { email: bilal.email })).toMatchObject({ isError: true, text: expect.stringContaining("can't remove yourself") });

  await join(bilal, sana, "admin");
  // Both requests began while both people were admins, so both carry the role admin.
  const asBilal = { ...tenantFor(bilal.orgId, bilal.userId), role: "admin" as const };
  const asSana = { ...tenantFor(bilal.orgId, sana.userId), role: "admin" as const };
  const results = await Promise.allSettled([removeMember(asBilal, { email: sana.email }), removeMember(asSana, { email: bilal.email })]);
  expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  const { results: left } = await env.AUTH_DB.prepare("SELECT userId, role FROM member WHERE organizationId = ?").bind(bilal.orgId).all();
  expect(left).toEqual([{ userId: expect.any(String), role: "admin" }]);

  // The same again, one after the other: a person who was just removed can't finish a removal they had started.
  await run("DELETE FROM member WHERE organizationId = ?", bilal.orgId);
  await join(bilal, bilal, "admin");
  await join(bilal, sana, "admin");
  await removeMember(asBilal, { email: sana.email });
  await expect(removeMember(asSana, { email: bilal.email })).rejects.toThrow(MemberProblem);
  expect(await roleIn(bilal, bilal)).toBe("admin");
});

// ---------- Logs, the page and the script ----------

it("writes no email address to the logs, also when the database fails", async () => {
  const lines: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...parts) => void lines.push(JSON.stringify(parts))));
  await join(ayesha, sana, "member");
  try {
    expect((await callToolAs(ayesha, "invite_member", { email: bilal.email })).isError).toBe(false);
    spies.push(vi.spyOn(env.AUTH_DB, "batch").mockRejectedValue(new Error(`Could not remove ${sana.email}`)) as never);
    const failed = await callToolAs(ayesha, "remove_member", { email: sana.email });
    expect(failed).toMatchObject({ isError: true, text: expect.stringContaining("may or may not") });
    expect(failed.text).not.toContain(sana.email);
    expect(lines.join()).toContain("Removing a member failed"); // proof that we really read the log
    expect(lines.join()).not.toContain("@example.test");
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  await leave(ayesha, sana);
});

it("shows invitations only to a verified person, on a page that never turns text into HTML", async () => {
  await setVerified(sana, false);
  const id = await openInvitation(bilal, sana);
  const list = () => sana.browser.fetch("/api/auth/organization/list-user-invitations");
  expect((await list()).status).toBe(403);
  await setVerified(sana, true);
  expect(((await (await list()).json()) as { id: string }[]).map((invitation) => invitation.id)).toContain(id);

  const page = await exports.default.fetch("http://localhost:5173/invitations");
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'"); // no other site can hide our button in a frame
  expect(await page.text()).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
});

it("verifies one address by hand, only after a yes", async () => {
  const query: Query = async (sql, params) => (await env.AUTH_DB.prepare(sql).bind(...params).all()).results as never;
  const isVerified = (user: TestUser) => env.AUTH_DB.prepare("SELECT emailVerified FROM user WHERE id = ?").bind(user.userId).first("emailVerified");
  await Promise.all([setVerified(ayesha, false), setVerified(bilal, false)]);

  expect(await verifyEmail(query, bilal.email, async () => false)).toContain("Nothing changed");
  expect(await isVerified(bilal)).toBe(0);
  expect(await verifyEmail(query, bilal.email, async (account) => account.name === "Bilal")).toContain("now verified");
  expect(await isVerified(bilal)).toBe(1);
  expect(await isVerified(ayesha)).toBe(0); // nobody else
  await expect(verifyEmail(query, "nobody@example.test", async () => true)).rejects.toThrow("Nobody has signed up");
});
