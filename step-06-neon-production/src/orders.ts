import type { Client } from "pg";
import { z } from "zod";

// One order can hold many products. The page shows this many of them, and product_count says how many there are.
const MOST_ITEMS = 10;

export const listOrdersOutput = z.object({
  currency: z.literal("PKR"),
  matching: z.object({ orders: z.number(), revenue: z.number() }).describe("Totals for every order that fits the filters, not only this page"),
  orders: z.array(
    z.object({
      order_number: z.number(),
      order_date: z.string(),
      customer: z.string(),
      total: z.number(),
      product_count: z.number().describe("How many different products are on the order"),
      items: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number() })).describe(`The first ${MOST_ITEMS} products on the order`),
    }),
  ),
  next_cursor: z.string().nullable().describe("Send this back as cursor to get the next page. null means this is the last page."),
});

export interface ListOrdersInput {
  from?: string;
  to?: string;
  customer?: string;
  product?: string;
  limit: number;
  cursor?: string;
}

/** The last order on a page: the next page starts right after it. */
type Position = [orderDate: string, orderNumber: number];
const positionSchema = z.tuple([z.iso.date(), z.int32()]);

// The cursor is only a bookmark. It holds no company, so changing it can't open another company's orders.
const writeCursor = (position: Position) => btoa(JSON.stringify(position));

/** Reads a cursor back, or returns null if it isn't one of ours. */
export function readCursor(cursor: string): Position | null {
  try {
    return positionSchema.parse(JSON.parse(atob(cursor)));
  } catch {
    return null;
  }
}

// The orders that fit the filters. null means "no filter". position() finds plain text inside a name,
// so a % or _ typed by a user is only a character, not a wildcard as it would be with LIKE.
const MATCHING = `
  FROM orders o
  JOIN customers c USING (org_id, customer_id)
  CROSS JOIN LATERAL (
    SELECT count(*) AS product_count, sum(i.quantity * i.unit_price) AS total,
           json_agg(json_build_object('product', p.name, 'quantity', i.quantity, 'unit_price', i.unit_price) ORDER BY p.name) AS items
    FROM order_items i JOIN products p USING (org_id, product_id)
    WHERE i.org_id = o.org_id AND i.order_id = o.order_id
  ) AS lines
  WHERE org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
    AND ($4::text IS NULL OR position(lower($4) IN lower(c.name)) > 0)
    AND ($5::text IS NULL OR EXISTS (
      SELECT 1 FROM order_items i JOIN products p USING (org_id, product_id)
      WHERE i.org_id = o.org_id AND i.order_id = o.order_id AND position(lower($5) IN lower(p.name)) > 0))`;

export async function listOrders(db: Client, orgId: string, input: ListOrdersInput, after: Position | null): Promise<z.infer<typeof listOrdersOutput>> {
  const filters = [orgId, input.from ?? null, input.to ?? null, input.customer ?? null, input.product ?? null];

  const totals = await db.query<{ orders: number; revenue: number }>(
    `SELECT count(*) AS orders, coalesce(sum(lines.total), 0)::bigint AS revenue ${MATCHING}`,
    filters,
  );

  // Newest first. "Smaller than the bookmark" means older, so new orders can't shift the pages.
  // One row more than the limit tells us whether there is another page.
  const { rows } = await db.query<z.infer<typeof listOrdersOutput>["orders"][number]>(
    `SELECT o.order_number, o.order_date, c.name AS customer, lines.total::bigint AS total, lines.product_count, lines.items
     ${MATCHING}
     AND ($6::date IS NULL OR (o.order_date, o.order_number) < ($6::date, $7::integer))
     ORDER BY o.order_date DESC, o.order_number DESC
     LIMIT $8`,
    [...filters, after?.[0] ?? null, after?.[1] ?? null, input.limit + 1],
  );

  const orders = rows.slice(0, input.limit).map((order) => ({ ...order, items: order.items.slice(0, MOST_ITEMS) }));
  const last = orders.at(-1);
  return {
    currency: "PKR",
    matching: totals.rows[0],
    orders,
    next_cursor: rows.length > input.limit && last ? writeCursor([last.order_date, last.order_number]) : null,
  };
}
