// Copies the demo company's sample sales into another company, so its people see data when they sign in.
// Run it with `npm run seed -- <company id>` (dev branch) or `npm run seed:step -- <company id>` (step-08 branch).
// This is a developer's script, run by hand. No MCP tool can reach it or choose a company.
import { Client } from "pg";
import { directUrl } from "./migrate.ts";

const DEMO = "org_demo";

// Tables that others point to come first. Each table is copied with every column except org_id.
const TABLES: [table: string, columns: string][] = [
  ["staging.flat_sales", "sheet_row, order_number, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity"],
  ["customers", "customer_id, name, email, city"],
  ["categories", "category_id, name"],
  ["products", "product_id, category_id, name, current_price, description, description_embedding, description_model"],
  ["orders", "order_id, order_number, customer_id, order_date"],
  ["order_items", "order_id, product_id, quantity, unit_price"],
];

/** Row-level security shows and saves rows of one company at a time: the one set here, until the transaction ends. */
const actAs = (db: Client, orgId: string) => db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

/** Copies the sample data into `orgId`, all of it or none of it, and returns how many rows each table got. */
export async function copySampleData(db: Client, orgId: string): Promise<Record<string, number>> {
  await db.query("BEGIN");
  try {
    await actAs(db, orgId);
    // Never mix sample rows into a company that already has sales.
    const { rows } = await db.query("SELECT 1 FROM customers WHERE org_id = $1 LIMIT 1", [orgId]);
    if (rows.length > 0) throw new Error("This company already has data, so nothing was copied.");

    const copied: Record<string, number> = {};
    for (const [table, columns] of TABLES) {
      // The IDs can stay the same, because the company is part of every key:
      // customer 2 of the demo company and customer 2 of yours are different rows.
      // Table and column names come from the fixed list above; the company is passed as a parameter.
      // One query can't work for two companies, so we read as the demo company, then save as the new one.
      await actAs(db, DEMO);
      const sample = await db.query<{ rows: unknown }>(`SELECT json_agg(t) AS rows FROM (SELECT ${columns} FROM ${table} WHERE org_id = $1) t`, [DEMO]);
      await actAs(db, orgId);
      const result = await db.query(
        `INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM json_populate_recordset(NULL::${table}, $2::json)`,
        [orgId, JSON.stringify(sample.rows[0].rows ?? [])],
      );
      copied[table] = result.rowCount ?? 0;
    }
    await db.query("COMMIT");
    return copied;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

// Only when this file is run directly, not when the tests import it.
if (import.meta.main) {
  const orgId = process.argv[2];
  const connectionString = process.env.DATABASE_URL;
  if (!orgId || !connectionString?.startsWith("postgres")) {
    console.error("Usage: npm run seed -- <company id>. DATABASE_URL must also be set in the file named in this npm script.");
    process.exit(1);
  }
  const db = new Client({ connectionString: directUrl(connectionString) });
  db.on("error", (error) => console.error("Database connection dropped:", error.message));
  try {
    await db.connect();
    console.table(await copySampleData(db, orgId));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
