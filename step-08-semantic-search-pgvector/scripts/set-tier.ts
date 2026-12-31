// Gives one company a database of its own. Do this before the company has any sales, because no data is moved.
// Run it with `npm run set-tier -- <company id> dedicated HYPERDRIVE_RETAILER` (dev) or `npm run set-tier:step -- ...` (live).
// This is a developer's script, run by hand. No MCP tool can reach it or change a company's tier.
import type { Client } from "pg";
import { DEDICATED_BINDINGS } from "../src/databases.ts";
import { withDatabase } from "./migrate-all.ts";

/** `shared` is the shared database, logged in as the owner, who can see every company's rows. */
export async function makeDedicated(shared: Client, orgId: string, binding: string): Promise<void> {
  if (!DEDICATED_BINDINGS.includes(binding)) throw new Error(`There is no connection named ${binding}. Known names: ${DEDICATED_BINDINGS.join(", ")}.`);
  await shared.query("BEGIN");
  try {
    await shared.query("LOCK TABLE tenants IN SHARE ROW EXCLUSIVE MODE"); // two of these scripts at once would wait for each other
    const { rows: users } = await shared.query<{ org_id: string }>("SELECT org_id FROM tenants WHERE org_id = $1 OR binding = $2", [orgId, binding]);
    if (users.some((row) => row.org_id === orgId)) throw new Error("This company already has a tier. Changing it would leave its data behind.");
    if (users.length > 0) throw new Error("Another company already uses that database. A dedicated database is for one company.");
    const { rows: data } = await shared.query(
      "SELECT 1 FROM customers WHERE org_id = $1 UNION ALL SELECT 1 FROM products WHERE org_id = $1 UNION ALL SELECT 1 FROM staging.flat_sales WHERE org_id = $1 UNION ALL SELECT 1 FROM company_settings WHERE org_id = $1 UNION ALL SELECT 1 FROM policy_documents WHERE org_id = $1 LIMIT 1",
      [orgId],
    );
    if (data.length > 0) throw new Error("This company already has data in the shared database. This script doesn't move data, so nothing was changed.");
    await shared.query("INSERT INTO tenants (org_id, tier, binding) VALUES ($1, 'dedicated', $2)", [orgId, binding]);
    await shared.query("COMMIT");
  } catch (error) {
    await shared.query("ROLLBACK");
    throw error;
  }
}

// Only when this file is run directly, not when the tests import it.
if (import.meta.main) {
  const [orgId, tier, binding] = process.argv.slice(2);
  const connectionString = process.env.DATABASE_URL;
  if (!orgId || tier !== "dedicated" || !binding || !connectionString?.startsWith("postgres")) {
    console.error("Usage: npm run set-tier -- <company id> dedicated <connection name>. A company you never set is shared. DATABASE_URL must also be set in the file named in this npm script.");
    process.exit(1);
  }
  try {
    await withDatabase(connectionString, (db) => makeDedicated(db, orgId, binding));
    console.log(`${orgId} now uses ${binding}, from its next request.`);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
