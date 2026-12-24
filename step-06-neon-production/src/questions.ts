import type { Client } from "pg";
import { z } from "zod";

/**
 * Every question starts from this one list of sales, joined from the five tables.
 * It is the only place that reads them, and it keeps only the caller's company ($1),
 * so no question below can reach another company's rows.
 * $2 and $3 are the first and last day to include; null means no limit.
 */
const SALES = `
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

// The ten questions. The model picks a name; it never sees or sends SQL. $4 is the most rows to return.
const QUESTIONS = {
  monthly_revenue: `
    SELECT to_char(order_date, 'YYYY-MM') AS month, sum(amount) AS revenue, count(DISTINCT order_id) AS orders
    FROM sales GROUP BY month ORDER BY month DESC LIMIT $4`,

  top_products: `
    SELECT product, category, sum(quantity) AS units_sold, sum(amount) AS revenue
    FROM sales GROUP BY product_id, product, category ORDER BY revenue DESC, product LIMIT $4`,

  best_customers: `
    SELECT customer, city, count(DISTINCT order_id) AS orders, sum(amount) AS revenue
    FROM sales GROUP BY customer_id, customer, city ORDER BY revenue DESC, customer LIMIT $4`,

  revenue_by_category: `
    SELECT category, sum(amount) AS revenue
    FROM sales GROUP BY category ORDER BY revenue DESC, category LIMIT $4`,

  revenue_by_city: `
    SELECT city, count(DISTINCT customer_id) AS customers, sum(amount) AS revenue
    FROM sales GROUP BY city ORDER BY revenue DESC, city LIMIT $4`,

  // First add up each order, then average the totals.
  average_order_value: `
    SELECT count(*) AS orders, round(avg(total))::bigint AS average_order, min(total) AS smallest_order, max(total) AS biggest_order
    FROM (SELECT sum(amount) AS total FROM sales GROUP BY order_id) AS order_totals
    HAVING count(*) > 0 LIMIT $4`,

  biggest_orders: `
    SELECT order_number, order_date, customer, sum(amount) AS total
    FROM sales GROUP BY order_id, order_number, order_date, customer ORDER BY total DESC, order_number LIMIT $4`,

  // Bought before, but not in the 60 days before the last day we are looking at.
  customers_who_stopped: `
    SELECT customer, max(order_date) AS last_order, count(DISTINCT order_id) AS orders, sum(amount) AS revenue
    FROM sales GROUP BY customer_id, customer
    HAVING max(order_date) < coalesce($3::date, (SELECT max(order_date) FROM sales)) - 60
    ORDER BY revenue DESC, customer LIMIT $4`,

  // Joins the sales to themselves: two lines of the same order. "<" keeps each pair once.
  bought_together: `
    SELECT a.product AS product_1, b.product AS product_2, count(*) AS orders_together
    FROM sales a JOIN sales b ON b.order_id = a.order_id AND a.product < b.product
    GROUP BY a.product, b.product ORDER BY orders_together DESC, product_1, product_2 LIMIT $4`,

  price_changes: `
    SELECT product, unit_price AS price, min(order_date) AS first_sold, max(order_date) AS last_sold
    FROM sales
    WHERE product_id IN (SELECT product_id FROM sales GROUP BY product_id HAVING count(DISTINCT unit_price) > 1)
    GROUP BY product, unit_price ORDER BY product, first_sold LIMIT $4`,
} as const;

export type Question = keyof typeof QUESTIONS;
export const questionSchema = z.enum(Object.keys(QUESTIONS) as [Question, ...Question[]]);

export const answerOutput = z.object({
  question: questionSchema,
  currency: z.literal("PKR"),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))),
  more_rows: z.boolean().describe("True when there were more rows than the limit"),
  sales_data: z
    .object({ first_order: z.string().nullable(), latest_order: z.string().nullable() })
    .describe("The dates the company's sales data covers. There is no data after latest_order."),
});

export interface QuestionInput {
  question: Question;
  from?: string;
  to?: string;
  limit: number;
}

export async function answerQuestion(db: Client, orgId: string, input: QuestionInput): Promise<z.infer<typeof answerOutput>> {
  // Ask for one row more than the limit. If it comes back, we know there was more to show.
  const { rows } = await db.query(SALES + QUESTIONS[input.question], [orgId, input.from ?? null, input.to ?? null, input.limit + 1]);
  const range = await db.query<{ first_order: string | null; latest_order: string | null }>(
    "SELECT min(order_date) AS first_order, max(order_date) AS latest_order FROM orders WHERE org_id = $1",
    [orgId],
  );
  return {
    question: input.question,
    currency: "PKR",
    rows: rows.slice(0, input.limit),
    more_rows: rows.length > input.limit,
    sales_data: range.rows[0],
  };
}
