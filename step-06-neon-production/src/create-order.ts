import type { Client } from "pg";
import { z } from "zod";

// strictObject refuses any field that isn't listed. So a price or a company sent by the model is an
// error it can see, not something we silently drop.
export const createOrderInput = z.strictObject({
  customer: z.string().trim().min(1).max(200).describe("An existing customer: the full name or the email address. Capital letters don't matter."),
  items: z
    .array(
      z.strictObject({
        product: z.string().trim().min(1).max(200).describe("The product's full name, for example 'Basmati Rice 5kg'. Capital letters don't matter."),
        quantity: z.number().int().min(1).max(10_000).describe("How many units, 1 to 10,000"),
      }),
    )
    .min(1)
    .max(50)
    .describe("The products on the order, each one once"),
  order_date: z.iso.date().optional().describe("The day of the order, for example '2026-11-30'. Leave out for today. It can't be in the future."),
});

export const createOrderOutput = z.object({
  order_number: z.number(),
  order_date: z.string(),
  customer: z.string(),
  currency: z.literal("PKR"),
  items: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
  total: z.number(),
});

/** Something in the request the model or user can fix. Its message is safe to show; other errors are not. */
export class OrderProblem extends Error {}

// Totals are added up as Postgres integers, which stop at about 2.1 billion.
const BIGGEST_LINE = 2_000_000_000;

/**
 * Finds one row of the caller's company by its name. Capital letters don't matter, unless two names
 * differ only by them; then the exact spelling decides.
 */
function pickOne<T extends { name: string }>(rows: T[], wanted: string): T | undefined {
  return rows.length > 1 ? rows.find((row) => row.name === wanted) : rows[0];
}

/** The caller's own names that share the most words with what was typed, to help fix a typo. */
async function suggest(db: Client, orgId: string, table: "customers" | "products", typed: string): Promise<string> {
  const { rows } = await db.query<{ name: string }>(
    `SELECT name FROM ${table} WHERE org_id = $1
     ORDER BY (SELECT count(*) FROM unnest(string_to_array(lower($2), ' ')) AS word
               WHERE length(word) > 2 AND position(word IN lower(name)) > 0) DESC, name
     LIMIT 5`,
    [orgId, typed],
  );
  return rows.length > 0 ? `Closest names: ${rows.map((row) => row.name).join(", ")}.` : `This company has no ${table} yet.`;
}

/** Saves an order and its lines. Run it inside one transaction: if anything here throws, nothing is kept. */
export async function createOrder(db: Client, orgId: string, input: z.infer<typeof createOrderInput>): Promise<z.infer<typeof createOrderOutput>> {
  // "Today" in Pakistan, where the customers are, not in the time zone of the server.
  const { rows: days } = await db.query<{ today: string }>("SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS today");
  const orderDate = input.order_date ?? days[0].today;
  if (orderDate > days[0].today) throw new OrderProblem(`order_date ${orderDate} is in the future. Today is ${days[0].today}. Use today or an earlier day.`);

  const customers = await db.query<{ customer_id: number; name: string }>(
    "SELECT customer_id, name FROM customers WHERE org_id = $1 AND (lower(name) = lower($2) OR lower(email) = lower($2))",
    [orgId, input.customer],
  );
  const customer = pickOne(customers.rows, input.customer);
  if (!customer) {
    throw new OrderProblem(
      customers.rows.length > 1
        ? `Several customers are called "${input.customer}". Use the customer's email address instead.`
        : `No customer called "${input.customer}". ${await suggest(db, orgId, "customers", input.customer)}`,
    );
  }

  // Check every product before saving anything, and report all the problems at once.
  const wanted = new Map<number, number>(); // product_id -> quantity
  const problems: string[] = [];
  for (const { product: typed, quantity } of input.items) {
    const products = await db.query<{ product_id: number; name: string; current_price: number }>(
      "SELECT product_id, name, current_price FROM products WHERE org_id = $1 AND lower(name) = lower($2)",
      [orgId, typed],
    );
    const product = pickOne(products.rows, typed);
    if (!product) problems.push(`No product called "${typed}". ${await suggest(db, orgId, "products", typed)}`);
    else if (wanted.has(product.product_id)) problems.push(`"${product.name}" is listed twice. List it once with the full quantity.`);
    else if (product.current_price * quantity > BIGGEST_LINE) problems.push(`${quantity} of "${product.name}" is too much for one order. Check the quantity.`);
    else wanted.set(product.product_id, quantity);
  }
  if (problems.length > 0) throw new OrderProblem(problems.join(" "));

  // Only one order per company picks a number at a time. Without this, two people ordering at the same
  // moment would both read the same highest number. The lock is freed when the transaction ends.
  await db.query("SELECT pg_advisory_xact_lock(hashtext('order_number'), hashtext($1))", [orgId]);
  const { rows: orders } = await db.query<{ order_id: number; order_number: number }>(
    `INSERT INTO orders (org_id, order_number, customer_id, order_date)
     SELECT $1, coalesce(max(order_number), 1000) + 1, $2, $3 FROM orders WHERE org_id = $1
     RETURNING order_id, order_number`,
    [orgId, customer.customer_id, orderDate],
  );

  // Postgres copies today's price from the product into the order line. It never comes from the model.
  await db.query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT p.org_id, $2, p.product_id, line.quantity, p.current_price
     FROM unnest($3::integer[], $4::integer[]) AS line (product_id, quantity)
     JOIN products p ON p.org_id = $1 AND p.product_id = line.product_id`,
    [orgId, orders[0].order_id, [...wanted.keys()], [...wanted.values()]],
  );

  // Read back what was really saved, so the reply can't differ from the database.
  const { rows: items } = await db.query<z.infer<typeof createOrderOutput>["items"][number]>(
    `SELECT p.name AS product, i.quantity, i.unit_price, i.quantity * i.unit_price AS line_total
     FROM order_items i JOIN products p USING (org_id, product_id)
     WHERE org_id = $1 AND i.order_id = $2 ORDER BY p.name`,
    [orgId, orders[0].order_id],
  );
  return {
    order_number: orders[0].order_number,
    order_date: orderDate,
    customer: customer.name,
    currency: "PKR",
    items,
    total: items.reduce((sum, item) => sum + item.line_total, 0),
  };
}
