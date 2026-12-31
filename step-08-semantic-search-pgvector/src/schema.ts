import type { Client } from "pg";
import { z } from "zod";

// The only tables this tool describes, each with the reason it exists. The model explains the design from these.
const TABLES = {
  customers: "One row per customer. Name, email and city are stored here once, so a customer can't have two cities.",
  categories: "One row per product category, so each category's name is spelled in one place.",
  products: "One row per product, with its category, today's price and a one-sentence description. description_embedding is that sentence as numbers, for search by meaning.",
  orders: "One row per order: its number, its date and which customer placed it.",
  order_items:
    "One row per product on an order. unit_price is the price on the day of the sale, a copy kept on purpose, because it must not change when products.current_price does.",
} as const;

export const schemaOutput = z.object({
  tables: z.array(
    z.object({
      table: z.string(),
      purpose: z.string(),
      your_rows: z.number().int().describe("How many rows the user's own company has in this table"),
      columns: z.array(z.object({ name: z.string(), type: z.string() })),
      keys: z.array(z.string()).describe("Primary key, unique and foreign key rules, as Postgres writes them"),
    }),
  ),
});

/** Reads the real design from Postgres's own catalog, so the answer can't fall behind the migrations. */
export async function describeSchema(db: Client, orgId: string): Promise<z.infer<typeof schemaOutput>> {
  const names = Object.keys(TABLES);

  const columns = await db.query<{ table: string; name: string; type: string }>(
    `SELECT table_name AS table, column_name AS name,
            -- Postgres calls a type from an extension USER-DEFINED here. Its own name, such as vector, says more.
            CASE data_type WHEN 'USER-DEFINED' THEN udt_name ELSE data_type END AS type
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY($1)
     ORDER BY table_name, ordinal_position`,
    [names],
  );

  // contype: p = primary key, u = unique, f = foreign key.
  const keys = await db.query<{ table: string; rule: string }>(
    `SELECT t.relname AS table, pg_get_constraintdef(c.oid) AS rule
     FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
     WHERE c.connamespace = 'public'::regnamespace AND t.relname = ANY($1) AND c.contype IN ('p', 'u', 'f')
     ORDER BY t.relname, array_position(ARRAY['p', 'u', 'f'], c.contype::text), c.conname`,
    [names],
  );

  // Only the caller's own rows are counted.
  const counts = await db.query<Record<string, number>>(
    `SELECT (SELECT count(*) FROM customers   WHERE org_id = $1) AS customers,
            (SELECT count(*) FROM categories  WHERE org_id = $1) AS categories,
            (SELECT count(*) FROM products    WHERE org_id = $1) AS products,
            (SELECT count(*) FROM orders      WHERE org_id = $1) AS orders,
            (SELECT count(*) FROM order_items WHERE org_id = $1) AS order_items`,
    [orgId],
  );

  return {
    tables: Object.entries(TABLES).map(([table, purpose]) => ({
      table,
      purpose,
      your_rows: counts.rows[0][table],
      columns: columns.rows.filter((c) => c.table === table).map(({ name, type }) => ({ name, type })),
      keys: keys.rows.filter((k) => k.table === table).map((k) => k.rule),
    })),
  };
}
