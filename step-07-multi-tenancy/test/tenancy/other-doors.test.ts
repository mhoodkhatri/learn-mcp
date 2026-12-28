import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, expect, it } from "vitest";
import { forTenant } from "../../src/db.ts";
import { resolveTenant, type TenantContext } from "../../src/tenant.ts";
import { allow, askForToken, callToolAs, readToken, redirectUrl, rpcAs, signUpAndConnect, startConnecting } from "../auth-helpers.ts";
import { asOwner, asRetailerOwner } from "../owner-db.ts";
import { type Company, everythingOf, TABLES, threeCompanies } from "./companies.ts";

// Ayesha: shared database. Rashid: a database of his own. Xenia: a third company, with rows in both.
let ayesha: Company;
let rashid: Company;
let xenia: Company;
beforeAll(async () => {
  ({ ayesha, rashid, xenia } = await threeCompanies());
}, 180_000);

const contextOf = async (user: Company): Promise<TenantContext> => {
  const result = await resolveTenant({ sub: user.userId, org_id: user.orgId, azp: "app" });
  if (!result.ok) throw new Error(result.reason);
  return result.tenant;
};
const pair = (direction: string): [me: Company, victim: Company] => (direction === "shared against dedicated" ? [ayesha, rashid] : [rashid, ayesha]);
const BOTH_WAYS = ["shared against dedicated", "dedicated against shared"];

// ---------- Guessing an order ----------

it.each(BOTH_WAYS)("%s: a guessed order bookmark opens only my own orders", async (direction) => {
  const [me] = pair(direction);
  // Every company has an order number 1 on 2026-11-15. This bookmark points just past it, so that order comes next.
  const guessed = btoa(JSON.stringify(["2026-11-15", 2]));
  const { data } = await callToolAs(me, "list_orders", { cursor: guessed });
  expect(data.orders.map((order: { customer: string }) => order.customer)).toEqual([`${me.name} Hidden Shop`]);
});

// ---------- A query that forgot its WHERE ----------

const COMPANIES_SEEN = TABLES.map((table) => `SELECT '${table}' AS name, array_agg(DISTINCT org_id) AS companies FROM ${table}`).join(" UNION ALL ");
const seen = async (db: Client) => Object.fromEntries((await db.query<{ name: string; companies: string[] }>(COMPANIES_SEEN)).rows.map((row) => [row.name, row.companies]));

it.each(["shared", "dedicated"])("%s database: a query with no WHERE still shows one company", async (tier) => {
  const me = tier === "shared" ? ayesha : rashid;
  // The owner, who skips the rules, sees at least two companies in every table. So there really is something to hide.
  const all = await (tier === "shared" ? asOwner : asRetailerOwner)(seen);
  for (const table of TABLES) expect(all[table], table).toEqual(expect.arrayContaining([me.orgId, xenia.orgId]));

  expect(await forTenant(await contextOf(me), seen)).toEqual(Object.fromEntries(TABLES.map((table) => [table, [me.orgId]])));
});

it.each(["shared", "dedicated"])("%s database: a change with no WHERE touches only my own row", async (tier) => {
  const me = tier === "shared" ? ayesha : rashid;
  const before = await everythingOf(xenia);
  const { rowCount } = await forTenant(await contextOf(me), (db) => db.query("UPDATE company_settings SET fiscal_year_start_month = 9"), "READ WRITE");
  expect(rowCount).toBe(1);
  expect(await everythingOf(xenia)).toBe(before);
});

// ---------- The settings cache ----------

it.each(BOTH_WAYS)("%s: a secret in the victim's cached settings reaches only the victim", async (direction) => {
  const [me, victim] = pair(direction);
  const planted = { currency: "AED", fiscal_year_start_month: 3, sales_threshold: 55_501_234 };
  await env.SETTINGS_CACHE.put(`org:${victim.orgId}:settings`, JSON.stringify(planted));
  await env.SETTINGS_CACHE.delete(`org:${me.orgId}:settings`);
  expect((await callToolAs(victim, "get_company_settings")).data).toEqual(planted); // the victim really gets it from the cache
  // Twice: the first answer comes from the database, the second from my own cached copy.
  for (let i = 0; i < 2; i++) expect((await callToolAs(me, "get_company_settings")).data).toMatchObject({ sales_threshold: me.price });
});

// ---------- Choosing a company I'm not in, while connecting ----------

it.each(BOTH_WAYS)("%s: nobody can connect to a company they aren't in", async (direction) => {
  const [me, victim] = pair(direction);
  const { browser } = me;
  const next = async (page: URL) => redirectUrl(await browser.postJson("/api/auth/oauth2/continue", { postLogin: true, oauth_query: page.search.slice(1) }));
  // Writes the company straight into my session, as if the check on the "choose a company" page had failed.
  const force = (company: Company) => env.AUTH_DB.prepare("UPDATE session SET activeOrganizationId = ? WHERE userId = ?").bind(company.orgId, me.userId).run();

  // 1. Asking for it on the "choose a company" page is refused.
  expect((await browser.postJson("/api/auth/organization/set-active", { organizationId: victim.orgId })).status).toBe(403);

  // 2. Even with the victim's company forced into my session, I am sent back to choose again.
  await force(victim);
  const app = await startConnecting(browser);
  expect(app.page.pathname).toBe("/select-company");
  expect((await next(app.page)).pathname).toBe("/select-company");

  // 3. With my own company I get as far as the Allow button. Swapping the company there gives no code either.
  await force(me);
  const consentPage = await next(app.page);
  expect(consentPage.pathname).toBe("/consent");
  await force(victim);
  const swapped = await browser.postJson("/api/auth/oauth2/consent", { accept: true, oauth_query: consentPage.search.slice(1) });
  expect(await swapped.text()).not.toContain("code=");
  expect(swapped.ok).toBe(false);

  // 4. The same steps with my own company work, so the refusals above were about the company.
  await force(me);
  const again = await startConnecting(browser);
  const { access_token } = await allow(browser, again, again.page.pathname === "/consent" ? again.page : await next(again.page));
  expect(readToken(access_token).org_id).toBe(me.orgId);
});

// ---------- After removal ----------

it("gives a removed person nothing: no tool with the old token, and no new token", async () => {
  const omar = await signUpAndConnect("Omar");
  const refresh = (token: string) => askForToken(omar.browser, { grant_type: "refresh_token", refresh_token: token, client_id: omar.clientId });
  // While he is a member, both work.
  expect((await rpcAs(omar, "tools/list")).error).toBeUndefined();
  const renewed = await refresh(omar.refreshToken);
  expect(renewed.status).toBe(200);
  const { access_token, refresh_token } = (await renewed.json()) as { access_token: string; refresh_token: string };
  const { tools } = (await rpcAs(omar, "tools/list")).result as { tools: { name: string }[] };
  expect(tools).toHaveLength(12);

  await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(omar.userId, omar.orgId).run();

  for (const token of [omar.token, access_token]) {
    for (const { name } of tools) {
      expect((await rpcAs({ ...omar, token }, "tools/call", { name, arguments: {} })).error?.message, name).toContain("no longer a member");
    }
  }
  const refused = await refresh(refresh_token);
  expect(refused.ok).toBe(false);
  expect(await refused.text()).not.toContain("access_token");
  // Connecting again gets no further than choosing a company, and he has none.
  expect((await startConnecting(omar.browser)).page.pathname).toBe("/select-company");
});
