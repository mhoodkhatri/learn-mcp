import { exports } from "cloudflare:workers";
import { escapeIdentifier, escapeLiteral, type Client } from "pg";
import { beforeAll, expect, it } from "vitest";
import { inTenantTransaction } from "../src/db.ts";
import { callToolAs, type TestUser } from "./auth-helpers.ts";
import { asConnector, asOwner } from "./owner-db.ts";
import { twoCompanies } from "./two-companies.ts";

let ayesha: TestUser;
let bilal: TestUser;
beforeAll(async () => {
  ({ ayesha, bilal } = await twoCompanies());
}, 120_000);

// ---------- Part 1: the rules, read from Postgres's own lists ----------

it("has forced row-level security, with the right policy, on every table except our own migration list", async () => {
  const { rows } = await asOwner((db) =>
    db.query(`
      SELECT c.oid::regclass::text AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
             (SELECT json_agg(json_build_object('for', p.cmd, 'roles', p.roles::text, 'using', p.qual, 'check', p.with_check))
              FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND c.relname <> 'schema_migrations'`),
  );
  expect(rows).toHaveLength(12);
  const rule = "(org_id = current_setting('app.tenant_id'::text, true))";
  for (const row of rows) {
    expect(row).toEqual({ table: row.table, enabled: true, forced: true, policies: [{ for: "ALL", roles: "{public}", using: rule, check: rule }] });
  }
});

it("leaves no way around the policies", async () => {
  const { rows } = await asOwner((db) =>
    db.query(`
      SELECT 'function with its owner''s rights: ' || p.oid::regprocedure AS problem
        FROM pg_proc p WHERE p.prosecdef AND p.pronamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
          AND has_function_privilege('sales_connector', p.oid, 'EXECUTE')
      UNION ALL
      SELECT 'view with its owner''s rights: ' || c.oid::regclass
        FROM pg_class c WHERE c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
          AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce(c.reloptions @> '{security_invoker=true}', false)))
          AND has_table_privilege('sales_connector', c.oid, 'SELECT')
      UNION ALL
      SELECT 'right to empty a table: ' || r.name || ' on ' || c.oid::regclass
        FROM pg_class c CROSS JOIN (VALUES ('sales_connector'), (current_user::text)) AS r (name)
        WHERE c.relkind = 'r' AND c.relnamespace IN ('public'::regnamespace, 'staging'::regnamespace) AND has_table_privilege(r.name, c.oid, 'TRUNCATE')
      UNION ALL
      -- Postgres checks keys across all companies. With the company in the key, a clash can't reveal another company's row.
      SELECT 'key without the company: ' || c.conname
        FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attname = 'org_id'
        WHERE c.contype IN ('p', 'u', 'f') AND NOT a.attnum = ANY (c.conkey)`),
  );
  expect(rows).toEqual([]);
});

// ---------- Part 2: try every table as another company ----------

const OTHER = "org_demo"; // it already has rows in every table but tenants and company_settings, which get one below
const ME = "org_matrix";

// Tries one statement and always undoes it. Returns the error's text, or how many rows it touched.
// It runs inside Postgres, so twelve tables don't need hundreds of slow trips over the internet.
const ATTEMPT = `
  CREATE FUNCTION pg_temp.attempt(statement text) RETURNS text LANGUAGE plpgsql AS $$
  DECLARE touched integer;
  BEGIN
    EXECUTE statement;
    GET DIAGNOSTICS touched = ROW_COUNT;
    RAISE EXCEPTION 'rows touched: %', touched;  -- failing on purpose undoes the statement
  EXCEPTION WHEN OTHERS THEN
    RETURN SQLERRM;
  END $$`;

it("keeps another company out of every table, even from the role that owns the tables", async () => {
  const results = await asOwner(async (db) => {
    await db.query("BEGIN");
    try {
      const { rows: tables } = await db.query<{ name: string }>(`
        SELECT c.oid::regclass::text AS name FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id'
        WHERE c.relkind = 'r' AND c.relnamespace IN ('public'::regnamespace, 'staging'::regnamespace) ORDER BY c.oid`);
      await db.query(`INSERT INTO tenants (org_id, tier, binding) VALUES ('${OTHER}', 'shared', 'HYPERDRIVE')`);
      await db.query(`INSERT INTO company_settings (org_id, currency, fiscal_year_start_month) VALUES ('${OTHER}', 'USD', 1)`);
      // Give my company a copy of the other company's rows, so "I see only mine" isn't true just because I have none.
      // ORDER BY oid above means tables that others point to come first.
      await db.query(tables.map(({ name }) => `INSERT INTO ${name} SELECT (json_populate_record(t, '{"org_id": "${ME}"}')).* FROM ${name} t WHERE org_id = '${OTHER}'`).join(";"));

      // Neon's owner role skips every policy, so it can't show that they work. This one can't skip them, and for
      // the length of this transaction it owns the tables, so it has every right except the ones the policies take away.
      const owner = escapeIdentifier(`matrix_${crypto.randomUUID()}`);
      await db.query(`
        CREATE ROLE ${owner} NOLOGIN NOBYPASSRLS;
        GRANT ${owner} TO CURRENT_USER WITH SET TRUE, INHERIT TRUE;
        GRANT USAGE, CREATE ON SCHEMA public, staging TO ${owner};
        ${tables.map(({ name }) => `ALTER TABLE ${name} OWNER TO ${owner}`).join(";")}`);
      const { rows: samples } = await db.query<{ row: string }>(
        `SELECT * FROM (${tables.map(({ name }, i) => `(SELECT ${i} AS i, to_json(t)::text AS row FROM ${name} t WHERE org_id = $1 LIMIT 1)`).join(" UNION ALL ")}) s ORDER BY i`,
        [OTHER],
      );
      await db.query(`SET LOCAL ROLE ${owner}`);
      await db.query(ATTEMPT);

      const found = [];
      for (const [i, { name }] of tables.entries()) {
        const setCompany = (orgId: string) => db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
        const insertTheirs = `INSERT INTO ${name} SELECT * FROM json_populate_record(NULL::${name}, ${escapeLiteral(samples[i].row)})`;

        await setCompany("");
        const { rows: [none] } = await db.query(`SELECT count(*) AS seen_with_no_company, pg_temp.attempt($1) AS saved_with_no_company FROM ${name}`, [insertTheirs]);
        await setCompany(ME);
        const { rows: [mine] } = await db.query(
          `SELECT count(*) FILTER (WHERE org_id = '${ME}') > 0 AS sees_mine, count(*) FILTER (WHERE org_id <> '${ME}') AS sees_theirs,
                  pg_temp.attempt($1) AS save_as_them, pg_temp.attempt($2) AS give_them_mine, pg_temp.attempt($3) AS change_theirs, pg_temp.attempt($4) AS delete_theirs
           FROM ${name}`,
          [
            insertTheirs,
            `UPDATE ${name} SET org_id = '${OTHER}'`,
            `UPDATE ${name} SET org_id = org_id WHERE org_id = '${OTHER}'`,
            `DELETE FROM ${name} WHERE org_id = '${OTHER}'`,
          ],
        );
        found.push({ table: name, ...none, ...mine });
      }
      return found;
    } finally {
      await db.query("ROLLBACK"); // the copy, the role and the ownership were never really saved
    }
  });

  expect(results).toHaveLength(12);
  for (const result of results) {
    const refused = `new row violates row-level security policy for table "${result.table.replace("staging.", "")}"`;
    expect(result).toEqual({
      table: result.table,
      seen_with_no_company: 0,
      saved_with_no_company: refused,
      sees_mine: true,
      sees_theirs: 0,
      save_as_them: refused,
      give_them_mine: refused,
      change_theirs: "rows touched: 0",
      delete_theirs: "rows touched: 0",
    });
  }
}, 120_000);

it("leaves no company behind on a connection that both companies share", async () => {
  // No org_id in this query, on purpose: only the policy decides what it sees.
  const seen = (db: Client) => db.query<{ org_id: string }>("SELECT DISTINCT org_id FROM customers").then(({ rows }) => rows.map((row) => row.org_id));
  await asConnector(async (db) => {
    for (let round = 0; round < 5; round++) {
      for (const { orgId } of [ayesha, bilal]) {
        expect(await inTenantTransaction(db, orgId, seen)).toEqual([orgId]);
        expect(await seen(db)).toEqual([]); // between two transactions, the connection sees nothing
      }
    }
  });
});

// ---------- Part 3: try every tool as another company ----------

it("shows Bilal his own data and nothing of Ayesha's, through every tool", async () => {
  // How to call each tool, and something of Bilal's own that the reply must contain.
  const calls: Record<string, [args: Record<string, unknown>, own: string]> = {
    answer_business_question: [{ question: "biggest_orders" }, "Bilal Only Shop"],
    compare_designs: [{}, '"normalized_total":100'],
    describe_schema: [{}, '"your_rows":1'],
    get_sales_summary: [{ group_by: "customer" }, '"total":{"orders":1,"units_sold":2,"revenue":100}'],
    list_company_members: [{}, bilal.email],
    list_my_companies: [{}, "Bilal's company"],
    get_company_settings: [{}, '"currency":"PKR"'],
    update_company_settings: [{ currency: "GBP" }, '"currency":"GBP"'],
    list_orders: [{}, '"matching":{"orders":1,"revenue":100}'],
    create_order: [{ customer: "Bilal Only Shop", items: [{ product: "Jute Bag", quantity: 1 }] }, '"order_number":2'],
  };
  // A new tool must be added to the list above, or this fails.
  expect(await toolNames(bilal)).toEqual(Object.keys(calls).sort());

  // Everything that would give Ayesha's company away: its ID, its people, its customers and its products.
  const { rows } = await asOwner((db) =>
    db.query<{ text: string }>("SELECT unnest(ARRAY[name, email]) AS text FROM customers WHERE org_id = $1 UNION SELECT name FROM products WHERE org_id = $1", [ayesha.orgId]),
  );
  const secrets = [ayesha.orgId, ayesha.email, ...rows.map((row) => row.text)];
  expect(secrets).toHaveLength(2 + 12 * 2 + 14);

  const check = async (tool: string) => {
    const [args, own] = calls[tool];
    const { text } = await callToolAs(bilal, tool, args);
    expect(text, tool).toContain(own);
    expect(secrets.filter((secret) => text.includes(secret)), tool).toEqual([]);
  };
  const { create_order: _last, update_company_settings: _change, ...reading } = calls;
  await Promise.all(Object.keys(reading).map(check));
  // Last, because these two change what the others show.
  await check("create_order");
  await check("update_company_settings");
});

async function toolNames(user: TestUser): Promise<string[]> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const line = (await response.text()).split("\n").find((text) => text.startsWith("data: "));
  return (JSON.parse(line!.slice("data: ".length)).result.tools as { name: string }[]).map((tool) => tool.name).sort();
}
