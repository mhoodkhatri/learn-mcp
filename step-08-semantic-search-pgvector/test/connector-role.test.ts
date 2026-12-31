import { expect, it } from "vitest";
import { forTenant } from "../src/db.ts";
import { asConnector, asOwner } from "./owner-db.ts";
import { tenantFor } from "./tenant-for.ts";

it("logs the server in as sales_connector, not as the owner", async () => {
  const { rows } = await forTenant(tenantFor("org_demo"), (db) => db.query<{ name: string }>("SELECT current_user AS name"));
  expect(rows[0].name).toBe("sales_connector");
});

it("gives that role no way around row-level security", async () => {
  const { rows } = await asOwner((db) =>
    db.query(`
      SELECT r.rolbypassrls AS skips_policies, r.rolsuper AS superuser, r.rolcreaterole AS makes_roles, r.rolcreatedb AS makes_databases,
             -- Being a member of a powerful role, such as neon_superuser, would be another way around.
             (SELECT count(*) FROM pg_auth_members m WHERE m.member = r.oid) AS memberships
      FROM pg_roles r WHERE r.rolname = 'sales_connector'`),
  );
  expect(rows).toEqual([{ skips_policies: false, superuser: false, makes_roles: false, makes_databases: false, memberships: 0 }]);
});

it("allows the role exactly these rights and no others", async () => {
  const { rows } = await asOwner((db) =>
    db.query<{ right: string }>(`
      SELECT table_schema || '.' || table_name || ' ' || privilege_type AS right
      FROM information_schema.role_table_grants WHERE grantee IN ('sales_connector', 'PUBLIC')
        AND table_schema NOT IN ('pg_catalog', 'information_schema')`),
  );
  expect(rows.map((row) => row.right).sort()).toEqual([
    "public.categories SELECT",
    "public.company_settings INSERT",
    "public.company_settings SELECT",
    "public.company_settings UPDATE",
    "public.customers SELECT",
    "public.order_items INSERT",
    "public.order_items SELECT",
    "public.orders INSERT",
    "public.orders SELECT",
    "public.policy_documents INSERT",
    "public.policy_documents SELECT",
    "public.policy_documents UPDATE",
    "public.policy_passages DELETE",
    "public.policy_passages INSERT",
    "public.policy_passages SELECT",
    "public.products SELECT",
    "public.tenants SELECT",
    "staging.flat_sales SELECT",
  ]);
});

it.each([
  ["make a table", "CREATE TABLE sneaky (id integer)", "permission denied for schema public"],
  ["add a column", "ALTER TABLE orders ADD COLUMN sneaky text", "must be owner of table orders"],
  ["drop a table", "DROP TABLE order_items", "must be owner of table order_items"],
  ["empty a table", "TRUNCATE order_items", "permission denied for table order_items"],
  ["change a price", "UPDATE products SET current_price = 1", "permission denied for table products"],
  ["delete an order", "DELETE FROM orders", "permission denied for table orders"],
])("refuses to let the role %s", async (_what, sql, message) => {
  await expect(asConnector((db) => db.query(sql))).rejects.toThrow(message);
});
