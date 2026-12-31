import type { Client } from "pg";
import { z } from "zod";
import { SALES, salesDates, salesDatesSchema } from "./sales.ts";

// How to group the sales. The model picks a name from this list; the SQL never comes from outside.
const GROUPS = {
  month: { name: "to_char(order_date, 'YYYY-MM')", groupBy: "to_char(order_date, 'YYYY-MM')", orderBy: "name DESC" },
  // Grouped by ID, so two products or customers with the same name would stay apart.
  product: { name: "product", groupBy: "product_id, product", orderBy: "revenue DESC, name" },
  customer: { name: "customer", groupBy: "customer_id, customer", orderBy: "revenue DESC, name" },
} as const;

export type GroupBy = keyof typeof GROUPS;
export const groupBySchema = z.enum(Object.keys(GROUPS) as [GroupBy, ...GroupBy[]]);

const figures = { orders: z.number(), units_sold: z.number(), revenue: z.number() };

export const summaryOutput = z.object({
  group_by: groupBySchema,
  currency: z.literal("PKR"),
  total: z.object(figures).describe("Everything in the period, including groups not shown in rows"),
  rows: z.array(z.object({ name: z.string().describe("The month (YYYY-MM), product or customer"), ...figures })),
  more_rows: z.boolean().describe("True when there were more groups than the limit"),
  sales_data: salesDatesSchema,
});

export interface SummaryInput {
  group_by: GroupBy;
  from?: string;
  to?: string;
  limit: number;
}

// An order with three products is three lines, so orders are counted once each with DISTINCT.
const FIGURES = "count(DISTINCT order_id) AS orders, coalesce(sum(quantity), 0)::bigint AS units_sold, coalesce(sum(amount), 0)::bigint AS revenue";

export async function summarizeSales(db: Client, orgId: string, input: SummaryInput): Promise<z.infer<typeof summaryOutput>> {
  const period = [orgId, input.from ?? null, input.to ?? null];
  const group = GROUPS[input.group_by];

  const total = await db.query(`${SALES} SELECT ${FIGURES} FROM sales`, period);
  // One row more than the limit tells us whether anything was left out.
  const { rows } = await db.query(
    `${SALES} SELECT ${group.name} AS name, ${FIGURES} FROM sales GROUP BY ${group.groupBy} ORDER BY ${group.orderBy} LIMIT $4`,
    [...period, input.limit + 1],
  );

  return {
    group_by: input.group_by,
    currency: "PKR",
    total: total.rows[0],
    rows: rows.slice(0, input.limit),
    more_rows: rows.length > input.limit,
    sales_data: await salesDates(db, orgId),
  };
}
