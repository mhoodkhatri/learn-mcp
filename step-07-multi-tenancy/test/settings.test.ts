import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, expect, it, vi } from "vitest";
import { makeDedicated } from "../scripts/set-tier.ts";
import { callToolAs, signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { asOwner, asRetailerOwner } from "./owner-db.ts";

// Bilal's company is on the shared tier. Rashid's has a database of its own. Sana's never saves any settings.
let bilal: TestUser;
let rashid: TestUser;
let sana: TestUser;
beforeAll(async () => {
  [bilal, rashid, sana] = await Promise.all([signUpAndConnect("Bilal"), signUpAndConnect("Rashid"), signUpAndConnect("Sana")]);
  await asOwner((db) => makeDedicated(db, rashid.orgId, "HYPERDRIVE_RETAILER"));
}, 120_000);

const DEFAULTS = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: null };
// Every change is answered with this warning, because a cached copy of the old settings may live a little longer.
const NOTE = "Saved, but get_company_settings may show the old settings for up to 5 minutes.";
const read = async (user: TestUser) => (await callToolAs(user, "get_company_settings")).data;
const change = (user: TestUser, settings: Record<string, unknown>) => callToolAs(user, "update_company_settings", settings);
const keyOf = (user: TestUser) => `org:${user.orgId}:settings`;
const setRole = (user: TestUser, role: string) =>
  env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?").bind(role, user.userId, user.orgId).run();

// ---------- Who may do what ----------

it("gives a company that saved nothing the defaults, also to an ordinary member, who may not change them", async () => {
  await setRole(sana, "member");
  expect(await read(sana)).toEqual(DEFAULTS);
  expect(await change(sana, { currency: "USD" })).toMatchObject({ isError: true, text: expect.stringContaining("Forbidden (403)") });
  expect(await asOwner(async (db) => (await db.query("SELECT 1 FROM company_settings WHERE org_id = $1", [sana.orgId])).rows)).toEqual([]);
});

it.each([
  ["an unknown currency", { currency: "RUPEES" }],
  ["month 13", { fiscal_year_start_month: 13 }],
  ["a threshold of 0", { sales_threshold: 0 }],
  ["no setting at all", {}],
  ["a company ID", { currency: "USD", org_id: "org_demo" }],
])("refuses %s", async (_what, settings) => {
  expect((await change(rashid, settings)).isError).toBe(true);
});

// ---------- One company's settings never reach another ----------

it("shows a change straight away, keeps the other settings, and saves it only in the company's own database", async () => {
  expect(await read(bilal)).toEqual(DEFAULTS); // now the defaults are in the cache, so the change below must clear them
  expect((await change(bilal, { currency: "USD", sales_threshold: 5000 })).data).toEqual({ ...DEFAULTS, currency: "USD", sales_threshold: 5000, note: NOTE });
  expect((await change(rashid, { currency: "AED" })).isError).toBe(false);

  expect(await read(bilal)).toEqual({ ...DEFAULTS, currency: "USD", sales_threshold: 5000 });
  expect(await read(rashid)).toEqual({ ...DEFAULTS, currency: "AED" });

  // null switches the threshold off, and leaving currency out keeps it.
  expect((await change(bilal, { sales_threshold: null })).data).toEqual({ ...DEFAULTS, currency: "USD", note: NOTE });
  expect(await read(bilal)).toEqual({ ...DEFAULTS, currency: "USD" });

  const companies = async (db: Client) => (await db.query<{ org_id: string }>("SELECT org_id FROM company_settings")).rows.map((row) => row.org_id);
  expect(await asOwner(companies)).toEqual([bilal.orgId]);
  expect(await asRetailerOwner(companies)).toEqual([rashid.orgId]);
}, 120_000);

it("won't move a company that has settings to a database of its own, because they would stay behind", async () => {
  await asRetailerOwner(async (db) => {
    await db.query("INSERT INTO company_settings (org_id, currency, fiscal_year_start_month) VALUES ('org_settled', 'PKR', 1)");
    await expect(makeDedicated(db, "org_settled", "HYPERDRIVE_RETAILER")).rejects.toThrow("already has data");
    await db.query("DELETE FROM company_settings WHERE org_id = 'org_settled'");
  });
});

// ---------- The cache ----------

it("answers from the company's own cached copy, which expires, and ignores a copy that makes no sense", async () => {
  const marked = { ...DEFAULTS, sales_threshold: 123 }; // only the cache holds this number
  await env.SETTINGS_CACHE.put(keyOf(sana), JSON.stringify(marked));
  expect(await read(sana)).toEqual(marked);

  await env.SETTINGS_CACHE.put(keyOf(sana), JSON.stringify({ currency: 5 }));
  expect(await read(sana)).toEqual(DEFAULTS);

  const { keys } = await env.SETTINGS_CACHE.list({ prefix: keyOf(sana) });
  const secondsLeft = keys[0].expiration! - Date.now() / 1000;
  expect(secondsLeft).toBeGreaterThan(200);
  expect(secondsLeft).toBeLessThanOrEqual(301);
});

it("still gives the right settings when the cache is down, and still saves a change when it can't clear it", async () => {
  await setRole(sana, "admin");
  const down = () => Promise.reject(new Error("KV is down"));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const broken = [vi.spyOn(env.SETTINGS_CACHE, "get"), vi.spyOn(env.SETTINGS_CACHE, "put"), vi.spyOn(env.SETTINGS_CACHE, "delete")];
  for (const method of broken) method.mockImplementation(down as never);
  try {
    expect((await change(sana, { currency: "EUR" })).data).toMatchObject({ currency: "EUR", note: expect.stringContaining("up to 5 minutes") });
    expect(await read(sana)).toEqual({ ...DEFAULTS, currency: "EUR" });
    const problems = log.mock.calls.map(([line]) => (JSON.parse(line as string) as { problem: string }).problem);
    expect(problems).toEqual(expect.arrayContaining(["Clearing the settings cache failed", "Reading the settings cache failed"]));
  } finally {
    for (const method of broken) method.mockRestore();
    log.mockRestore();
  }
});

// ---------- Which companies am I in? ----------

it("lists only the caller's own companies, and marks the one they are connected to", async () => {
  // Sana also joins Bilal's company, as an ordinary member. Rashid's company must not be in her list.
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), bilal.orgId, sana.userId, new Date().toISOString())
    .run();
  const { data, text } = await callToolAs(sana, "list_my_companies");
  expect(data.companies).toEqual([
    { name: "Bilal's company", role: "member", connected: false },
    { name: "Sana's company", role: "admin", connected: true },
  ]);
  expect(data.to_switch).toContain("connect it again");
  expect(text).not.toContain(bilal.orgId); // names only: an ID would invite the model to send it to a tool
});
