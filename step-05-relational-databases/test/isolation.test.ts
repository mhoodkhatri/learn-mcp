import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { callToolAs, signUpAndConnect } from "./auth-helpers.ts";

// Each test starts with an empty notes store.
beforeEach(async () => {
  const { keys } = await env.NOTES.list();
  await Promise.all(keys.map((key) => env.NOTES.delete(key.name)));
});

it("stores each note under its owner's company and user", async () => {
  const ayesha = await signUpAndConnect("Ayesha");
  const { data } = await callToolAs(ayesha, "create_note", { title: "Called Karachi Foods", body: "Wants prices", tag: "call" });
  const { keys } = await env.NOTES.list();
  expect(keys.map((key) => key.name)).toEqual([`org:${ayesha.orgId}:user:${ayesha.userId}:note:${data.id}`]);
});

it("doesn't let one user read, list or delete another user's note, even with its exact ID", async () => {
  const ayesha = await signUpAndConnect("Ayesha");
  const bilal = await signUpAndConnect("Bilal");
  const { data: note } = await callToolAs(ayesha, "create_note", { title: "Private deal", body: "10% discount", tag: "meeting" });

  // Bilal knows the exact ID, but it is looked up under his own prefix, so it isn't there.
  const read = await callToolAs(bilal, "get_note", { id: note.id });
  expect(read.isError).toBe(true);
  expect(read.text).toContain("No note has the ID");

  const list = await callToolAs(bilal, "list_notes", {});
  expect(list.data.total).toBe(0);

  const remove = await callToolAs(bilal, "delete_note", { id: note.id });
  expect(remove.isError).toBe(true);

  // Ayesha's note is untouched.
  const stillThere = await callToolAs(ayesha, "get_note", { id: note.id });
  expect(stillThere.data.body).toBe("10% discount");
});

it("lets a company admin list the company's members", async () => {
  const ayesha = await signUpAndConnect("Ayesha");
  const { isError, data } = await callToolAs(ayesha, "list_company_members");
  expect(isError).toBe(false);
  expect(data.members).toEqual([expect.objectContaining({ name: "Ayesha", email: ayesha.email, role: "admin" })]);
});

it("refuses the admin tool to a member, with a clear 403-style error", async () => {
  const bilal = await signUpAndConnect("Bilal");
  // Demote Bilal to member in his company. The role is read from the database on every call,
  // so this applies to his very next request, with the token he already has.
  await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(bilal.userId, bilal.orgId).run();

  const { isError, text, data } = await callToolAs(bilal, "list_company_members");
  expect(isError).toBe(true);
  expect(text).toContain("Forbidden (403)");
  expect(data).toBeUndefined();
});
