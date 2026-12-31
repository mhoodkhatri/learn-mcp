import type { Client } from "pg";
import { z } from "zod";

/**
 * Every total starts from this one list of sales, joined from the five tables.
 * It is the only place that reads them, and it keeps only the caller's company ($1),
 * so nothing built on it can reach another company's rows.
 * $2 and $3 are the first and last day to include; null means no limit.
 */
export const SALES = `
  WITH sales AS (
    SELECT o.order_id, o.order_number, o.order_date,
           c.customer_id, c.name AS customer, c.city,
           p.product_id, p.name AS product, g.name AS category,
           i.quantity, i.unit_price, i.quantity * i.unit_price AS amount
    FROM order_items i
    JOIN orders o     USING (org_id, order_id)
    JOIN customers c  USING (org_id, customer_id)
    JOIN products p   USING (org_id, product_id)
    JOIN categories g USING (org_id, category_id)
    WHERE org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
  )`;

export const salesDatesSchema = z
  .object({ first_order: z.string().nullable(), latest_order: z.string().nullable() })
  .describe("The dates the company's sales data covers. There is no data after latest_order.");

/** The first and latest order date, so the model knows what "last month" can mean for this company. */
export async function salesDates(db: Client, orgId: string): Promise<z.infer<typeof salesDatesSchema>> {
  const { rows } = await db.query("SELECT min(order_date) AS first_order, max(order_date) AS latest_order FROM orders WHERE org_id = $1", [orgId]);
  return rows[0];
}
