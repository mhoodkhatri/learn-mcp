import type { Client } from "pg";
import { z } from "zod";

// One question, asked of both designs. The flat table can only add up a cell that holds a single number,
// so its crowded cells ('980; 430') have to be left out.
const COMPARISONS = {
  revenue_by_city: {
    flat: `SELECT customer_city AS name, coalesce(sum(unit_price::int * quantity::int) FILTER (WHERE product_name NOT LIKE '%;%'), 0) AS revenue
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_city`,
    normalized: `SELECT c.city AS name, sum(i.unit_price * i.quantity) AS revenue
                 FROM order_items i JOIN orders o USING (org_id, order_id) JOIN customers c USING (org_id, customer_id)
                 WHERE org_id = $1 GROUP BY c.city`,
  },
  revenue_by_product: {
    flat: `SELECT product_name AS name, coalesce(sum(unit_price::int * quantity::int) FILTER (WHERE product_name NOT LIKE '%;%'), 0) AS revenue
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY product_name`,
    normalized: `SELECT p.name, sum(i.unit_price * i.quantity) AS revenue
                 FROM order_items i JOIN products p USING (org_id, product_id)
                 WHERE org_id = $1 GROUP BY p.name`,
  },
} as const;

export type Comparison = keyof typeof COMPARISONS;
export const comparisonSchema = z.enum(Object.keys(COMPARISONS) as [Comparison, ...Comparison[]]);

// The most differences and customers to list, so a big company's answer stays small enough for the model.
const MOST = 30;

export const compareOutput = z.object({
  question: comparisonSchema,
  currency: z.literal("PKR"),
  flat_total: z.number(),
  normalized_total: z.number(),
  differences: z
    .array(z.object({ name: z.string(), flat: z.number(), normalized: z.number() }))
    .describe("Only the rows where the two designs disagree, biggest gap first"),
  anomalies: z.object({
    customers_with_several_cities: z.array(
      z.object({
        customer: z.string(),
        cities_in_flat_table: z.array(z.object({ city: z.string(), sheet_rows: z.number(), first_order: z.string(), latest_order: z.string() })),
        city_in_normalized_tables: z.string().nullable(),
      }),
    ),
    crowded_rows: z.number().describe("Flat rows with several products in one cell, which can't be added up"),
    flat_rows_repeating_customer_details: z.number(),
    normalized_customer_rows: z.number(),
  }),
});

export async function compareDesigns(db: Client, orgId: string, question: Comparison): Promise<z.infer<typeof compareOutput>> {
  type Row = { name: string; revenue: number };
  const flat = await db.query<Row>(COMPARISONS[question].flat, [orgId]);
  const normalized = await db.query<Row>(COMPARISONS[question].normalized, [orgId]);

  const total = (rows: Row[]) => rows.reduce((sum, row) => sum + row.revenue, 0);
  const flatByName = new Map(flat.rows.map((row) => [row.name, row.revenue]));
  const normalizedByName = new Map(normalized.rows.map((row) => [row.name, row.revenue]));
  const differences = [...new Set([...flatByName.keys(), ...normalizedByName.keys()])]
    .map((name) => ({ name, flat: flatByName.get(name) ?? 0, normalized: normalizedByName.get(name) ?? 0 }))
    // A crowded name such as 'A; B' exists only in the flat table, so it counts as a difference even at 0.
    .filter((row) => row.flat !== row.normalized || !normalizedByName.has(row.name))
    .sort((a, b) => Math.abs(b.flat - b.normalized) - Math.abs(a.flat - a.normalized))
    .slice(0, MOST);

  // The email identifies a customer. More than one city for the same email is a contradiction.
  const cities = await db.query<{ customer: string; now: string | null; city: string; sheet_rows: number; first_order: string; latest_order: string }>(
    `SELECT f.customer_name AS customer, c.city AS now, f.customer_city AS city, count(*) AS sheet_rows,
            min(f.order_date) AS first_order, max(f.order_date) AS latest_order
     FROM staging.flat_sales f
     LEFT JOIN customers c ON c.org_id = f.org_id AND c.email = f.customer_email
     WHERE f.org_id = $1 AND f.customer_email IN (
       SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
       GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1
       ORDER BY customer_email LIMIT ${MOST})
     GROUP BY f.customer_email, f.customer_name, c.city, f.customer_city
     ORDER BY f.customer_name, first_order`,
    [orgId],
  );
  const customers = [...new Set(cities.rows.map((row) => row.customer))];

  const counts = await db.query<{ crowded: number; flat_rows: number; customers: number }>(
    `SELECT (SELECT count(*) FROM staging.flat_sales WHERE org_id = $1 AND product_name LIKE '%;%') AS crowded,
            (SELECT count(*) FROM staging.flat_sales WHERE org_id = $1) AS flat_rows,
            (SELECT count(*) FROM customers WHERE org_id = $1) AS customers`,
    [orgId],
  );

  return {
    question,
    currency: "PKR",
    flat_total: total(flat.rows),
    normalized_total: total(normalized.rows),
    differences,
    anomalies: {
      customers_with_several_cities: customers.map((customer) => {
        const rows = cities.rows.filter((row) => row.customer === customer);
        return {
          customer,
          cities_in_flat_table: rows.map(({ city, sheet_rows, first_order, latest_order }) => ({ city, sheet_rows, first_order, latest_order })),
          city_in_normalized_tables: rows[0].now,
        };
      }),
      crowded_rows: counts.rows[0].crowded,
      flat_rows_repeating_customer_details: counts.rows[0].flat_rows,
      normalized_customer_rows: counts.rows[0].customers,
    },
  };
}
