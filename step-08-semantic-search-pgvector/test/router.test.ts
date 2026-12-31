/// <reference types="vite/types/importMeta.d.ts" />
import { Client } from "pg";
import { beforeAll, expect, it, vi } from "vitest";
import { forgotten, migrateEach } from "../scripts/migrate-all.ts";
import { makeDedicated } from "../scripts/set-tier.ts";
import { forTenant } from "../src/db.ts";
import { resolveTenant, type TenantContext } from "../src/tenant.ts";
import { callToolAs, signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { asConnector, asOwner, asRetailerOwner } from "./owner-db.ts";
import { tenantFor } from "./tenant-for.ts";
import { addOneSale } from "./two-companies.ts";

// Bilal's company is on the shared tier. Rashid's is the retailer, with a database of its own. Each has one sale in
// its own database, and a planted customer in the OTHER database, which must never show up in an answer.
let bilal: TestUser;
let rashid: TestUser;
const PLANTED = "Planted In The Wrong Database";
const plant = (db: Client, orgId: string) => db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 99, $2, 'planted@example.test', 'Nowhere')", [orgId, PLANTED]);

beforeAll(async () => {
  [bilal, rashid] = await Promise.all([signUpAndConnect("Bilal"), signUpAndConnect("Rashid")]);
  await asOwner(async (db) => {
    await makeDedicated(db, rashid.orgId, "HYPERDRIVE_RETAILER");
    await addOneSale(db, bilal.orgId);
    await plant(db, rashid.orgId);
  });
  await asRetailerOwner(async (db) => {
    await addOneSale(db, rashid.orgId);
    await plant(db, bilal.orgId);
  });
}, 120_000);

const contextOf = async (user: TestUser): Promise<TenantContext> => {
  const result = await resolveTenant({ sub: user.userId, org_id: user.orgId, azp: "app" });
  if (!result.ok) throw new Error(result.reason);
  return result.tenant;
};
const customersOf = (user: TestUser) => async (db: Client) =>
  (await db.query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 ORDER BY name", [user.orgId])).rows.map((row) => row.name);

// ---------- The router ----------

it("opens the shared database for one company and the retailer's own for the other", async () => {
  const [shared, dedicated] = await Promise.all([contextOf(bilal), contextOf(rashid)]);
  expect(shared).toMatchObject({ tier: "shared", binding: "HYPERDRIVE" });
  expect(dedicated).toMatchObject({ tier: "dedicated", binding: "HYPERDRIVE_RETAILER" });
  const nameOf = (tenant: TenantContext) => forTenant(tenant, async (db) => (await db.query<{ name: string }>("SELECT current_database() AS name")).rows[0].name);
  expect(await nameOf(shared)).toMatch(/^learn_mcp_test_\d+$/);
  expect(await nameOf(dedicated)).toMatch(/^learn_mcp_test_\d+_retailer$/);
});

it("never reads a company's rows from the wrong database", async () => {
  expect(await forTenant(await contextOf(bilal), customersOf(bilal))).toEqual(["Bilal Only Shop"]);
  expect(await forTenant(await contextOf(rashid), customersOf(rashid))).toEqual(["Bilal Only Shop"]); // his one sale has the same shop name
  // The same through a tool: the unknown-customer error lists the names it can see.
  const { text } = await callToolAs(rashid, "create_order", { customer: "Planted", items: [{ product: "Jute Bag", quantity: 1 }] });
  expect(text).toContain("Bilal Only Shop");
  expect(text).not.toContain(PLANTED);
});

it("saves a new order in the company's own database only", async () => {
  const order = { customer: "Bilal Only Shop", items: [{ product: "Jute Bag", quantity: 3 }] };
  const replies = await Promise.all([callToolAs(bilal, "create_order", order), callToolAs(rashid, "create_order", order)]);
  expect(replies.map((reply) => reply.isError)).toEqual([false, false]);
  const count = (user: TestUser) => async (db: Client) => (await db.query<{ n: number }>("SELECT count(*) AS n FROM orders WHERE org_id = $1", [user.orgId])).rows[0].n;
  expect(await asOwner(async (db) => [await count(bilal)(db), await count(rashid)(db)])).toEqual([2, 0]);
  expect(await asRetailerOwner(async (db) => [await count(bilal)(db), await count(rashid)(db)])).toEqual([0, 2]);
});

it("keeps row-level security on in the dedicated database too", async () => {
  // No company in this query, on purpose. The demo company's sample rows and the planted one are in there as well.
  const seen = await forTenant(await contextOf(rashid), (db) => db.query<{ org_id: string }>("SELECT DISTINCT org_id FROM customers"));
  expect(seen.rows).toEqual([{ org_id: rashid.orgId }]);
});

// ---------- When something is missing, refuse ----------

it("refuses a dedicated company whose connection is missing, and doesn't fall back to the shared database", async () => {
  const lost = await signUpAndConnect("Lost");
  await asOwner(async (db) => {
    await db.query("INSERT INTO tenants (org_id, tier, binding) VALUES ($1, 'dedicated', 'HYPERDRIVE_GONE')", [lost.orgId]);
    await plant(db, lost.orgId);
  });
  await expect(forTenant(await contextOf(lost), customersOf(lost))).rejects.toThrow("No dedicated database connection is named HYPERDRIVE_GONE");
  const reply = await callToolAs(lost, "list_orders");
  expect(reply.isError).toBe(true);
  expect(reply.data).toBeUndefined();
});

it("refuses a tier and a connection that don't belong together", async () => {
  await expect(forTenant({ ...tenantFor("org_demo"), tier: "dedicated" }, async () => "ran")).rejects.toThrow("No dedicated database");
  await expect(forTenant({ ...tenantFor("org_demo"), binding: "HYPERDRIVE_RETAILER" }, async () => "ran")).rejects.toThrow("No shared database");
  // A real name in our settings, but not a database.
  await expect(forTenant({ ...tenantFor("org_demo"), tier: "dedicated", binding: "AUTH_DB" }, async () => "ran")).rejects.toThrow("No dedicated database");
});

it("refuses the request when the tier can't be looked up, instead of assuming shared", async () => {
  const broken = vi.spyOn(Client.prototype, "connect").mockImplementation(() => Promise.reject(new Error("the network is down")));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await resolveTenant({ sub: rashid.userId, org_id: rashid.orgId, azp: "app" })).toMatchObject({ ok: false, status: 503 });
    await expect(callToolAs(rashid, "list_company_members")).rejects.toThrow("answered 503");
  } finally {
    broken.mockRestore();
    log.mockRestore();
  }
});

// ---------- Who may choose a tier ----------

it.each([
  ["add", "INSERT INTO tenants (org_id, tier, binding) VALUES ('org_demo', 'dedicated', 'HYPERDRIVE_RETAILER')"],
  ["change", "UPDATE tenants SET binding = 'HYPERDRIVE_RETAILER'"],
  ["remove", "DELETE FROM tenants"],
])("doesn't let the server's own login %s a tier", async (_what, sql) => {
  await expect(asConnector((db) => db.query(sql))).rejects.toThrow("permission denied for table tenants");
});

it("doesn't accept a tier that contradicts its connection", async () => {
  const save = (tier: string, binding: string) => asOwner((db) => db.query("INSERT INTO tenants (org_id, tier, binding) VALUES ('org_wrong', $1, $2)", [tier, binding]));
  await expect(save("dedicated", "HYPERDRIVE")).rejects.toThrow("tier_matches_binding");
  await expect(save("shared", "HYPERDRIVE_RETAILER")).rejects.toThrow("tier_matches_binding");
});

it("stops the set-tier script before it can strand or mix data", async () => {
  await asOwner(async (db) => {
    await expect(makeDedicated(db, "org_new", "HYPERDRIVE_TYPO")).rejects.toThrow("no connection named HYPERDRIVE_TYPO");
    await expect(makeDedicated(db, "org_new", "HYPERDRIVE_RETAILER")).rejects.toThrow("Another company already uses that database");
    await expect(makeDedicated(db, rashid.orgId, "HYPERDRIVE_RETAILER")).rejects.toThrow("already has a tier");
  });
  await asRetailerOwner(async (db) => {
    // This database's own tenants table is empty, so here the name is free.
    await expect(makeDedicated(db, "org_demo", "HYPERDRIVE_RETAILER")).rejects.toThrow("already has data");
    expect((await db.query("SELECT 1 FROM tenants")).rows).toEqual([]);
  });
});

it("keeps tiers and connection names out of every tool", () => {
  const files = import.meta.glob<string>("../src/*.ts", { query: "?raw", import: "default", eager: true });
  const naming = Object.keys(files).filter((file) => /\btier\b|HYPERDRIVE|\bbinding\b/.test(files[file]));
  expect(naming.sort()).toEqual(["../src/databases.ts", "../src/db.ts", "../src/tenant.ts"]);
});

// ---------- The same design everywhere ----------

it("has run the same migrations in both databases", async () => {
  const list = (db: Client) => db.query("SELECT name, checksum FROM schema_migrations ORDER BY name").then(({ rows }) => rows);
  const [shared, dedicated] = await Promise.all([asOwner(list), asRetailerOwner(list)]);
  expect(shared.at(-1)).toMatchObject({ name: "010_policies_and_meaning.sql" });
  expect(dedicated).toEqual(shared);
});

it("migrates the other databases when one fails, and says which one failed", async () => {
  const results = await migrateEach(["DATABASE_URL", "DATABASE_URL_BROKEN", "DATABASE_URL_RETAILER"], async (name) => {
    if (name === "DATABASE_URL_BROKEN") throw new Error("it is asleep");
    return name === "DATABASE_URL" ? [] : ["009_company_settings.sql"];
  });
  expect(results).toEqual([
    { database: "DATABASE_URL", ok: true, note: "Up to date" },
    { database: "DATABASE_URL_BROKEN", ok: false, note: "it is asleep" },
    { database: "DATABASE_URL_RETAILER", ok: true, note: "Applied: 009_company_settings.sql" },
  ]);
});

it("notices a company database that nobody gave the script", () => {
  expect(forgotten(["HYPERDRIVE", "HYPERDRIVE_RETAILER"], ["DATABASE_URL"])).toEqual([expect.objectContaining({ database: "DATABASE_URL_RETAILER", ok: false })]);
  expect(forgotten(["HYPERDRIVE", "HYPERDRIVE_RETAILER"], ["DATABASE_URL", "DATABASE_URL_RETAILER"])).toEqual([]);
});
