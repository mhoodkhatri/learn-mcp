import { expect, it } from "vitest";
import { forTenant } from "../src/db.ts";
import { tenantFor } from "./tenant-for.ts";

it("reaches the test run's own database, never your dev or live one", async () => {
  const { rows } = await forTenant(tenantFor("org_demo"), (db) => db.query<{ name: string }>("SELECT current_database() AS name"));
  expect(rows[0].name).toMatch(/^learn_mcp_test_\d+$/);
});

it("refuses to write, because the tools only read", async () => {
  const write = forTenant(tenantFor("org_demo"), (db) => db.query("INSERT INTO schema_migrations (name, checksum) VALUES ('999_sneaky.sql', 'x')"));
  await expect(write).rejects.toThrow("read-only transaction");
});

it("passes values as parameters, so a quote in a name is only text", async () => {
  const name = "O'Brien'; DROP TABLE schema_migrations; --";
  const { rows } = await forTenant(tenantFor("org_demo"), (db) => db.query<{ name: string }>("SELECT $1::text AS name", [name]));
  expect(rows[0].name).toBe(name);
});
