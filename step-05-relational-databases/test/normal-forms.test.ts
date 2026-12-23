import { Client } from "pg";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { readFromDb } from "../src/db.ts";

// Worked out from the spreadsheet file with a separate script, not with our SQL.
// If a migration loses, repeats or mixes up a line, these no longer match.
const ORDER_LINES = 273;
const REVENUE = 2_375_290;

it("1NF: puts one product in each row", async () => {
  const { rows } = await readFromDb((db) =>
    db.query<{ crowded: number }>(
      "SELECT count(*)::int AS crowded FROM staging.sales_1nf WHERE org_id = $1 AND (product_name LIKE '%;%' OR category LIKE '%;%')",
      ["org_demo"],
    ),
  );
  expect(rows[0].crowded).toBe(0);
});

it("1NF: keeps every order line and every rupee", async () => {
  const { rows } = await readFromDb((db) =>
    db.query<{ lines: number; revenue: number }>(
      "SELECT count(*)::int AS lines, sum(unit_price * quantity)::int AS revenue FROM staging.sales_1nf WHERE org_id = $1",
      ["org_demo"],
    ),
  );
  expect(rows[0]).toEqual({ lines: ORDER_LINES, revenue: REVENUE });
});

it("2NF: stores each product and each order once", async () => {
  const { rows } = await readFromDb((db) =>
    db.query<{ products: number; orders: number; lines: number }>(
      `SELECT (SELECT count(*)::int FROM staging.products_2nf    WHERE org_id = $1) AS products,
              (SELECT count(*)::int FROM staging.orders_2nf      WHERE org_id = $1) AS orders,
              (SELECT count(*)::int FROM staging.order_items_2nf WHERE org_id = $1) AS lines`,
      ["org_demo"],
    ),
  );
  expect(rows[0]).toEqual({ products: 14, orders: 120, lines: ORDER_LINES });
});

it("2NF: joining the three tables gives back exactly the rows we started with", async () => {
  const { rows } = await readFromDb((db) =>
    db.query<{ missing: number }>(
      `SELECT count(*)::int AS missing FROM (
         SELECT org_id, order_number, product_name, category, unit_price, quantity, order_date, customer_name, customer_email, customer_city
         FROM staging.sales_1nf WHERE org_id = $1
         EXCEPT
         SELECT org_id, order_number, product_name, category, unit_price, quantity, order_date, customer_name, customer_email, customer_city
         FROM staging.order_items_2nf
         JOIN staging.orders_2nf   USING (org_id, order_number)
         JOIN staging.products_2nf USING (org_id, product_name)
       ) AS lost`,
      ["org_demo"],
    ),
  );
  expect(rows[0].missing).toBe(0);
});

it("2NF: a new catalog price doesn't change what customers paid before", async () => {
  const { rows } = await readFromDb((db) =>
    db.query<{ current_price: number; prices_paid: number[] }>(
      `SELECT p.current_price, array_agg(DISTINCT i.unit_price ORDER BY i.unit_price) AS prices_paid
       FROM staging.products_2nf p
       JOIN staging.order_items_2nf i USING (org_id, product_name)
       WHERE org_id = $1 AND product_name = 'Sunflower Oil 1L'
       GROUP BY p.current_price`,
      ["org_demo"],
    ),
  );
  expect(rows).toEqual([{ current_price: 700, prices_paid: [620, 700] }]);
});

it("3NF: every sale is still there in the five final tables", async () => {
  const { rows } = await readFromDb((db) =>
    db.query<{ customers: number; categories: number; lines: number; revenue: number }>(
      `SELECT count(DISTINCT c.customer_id)::int AS customers, count(DISTINCT g.category_id)::int AS categories,
              count(*)::int AS lines, sum(i.unit_price * i.quantity)::int AS revenue
       FROM order_items i
       JOIN orders o     USING (org_id, order_id)
       JOIN customers c  USING (org_id, customer_id)
       JOIN products p   USING (org_id, product_id)
       JOIN categories g USING (org_id, category_id)
       WHERE org_id = $1`,
      ["org_demo"],
    ),
  );
  expect(rows[0]).toEqual({ customers: 12, categories: 5, lines: ORDER_LINES, revenue: REVENUE });
});

it("3NF: gives Karachi Foods one city, the one on its latest order", async () => {
  const { rows } = await readFromDb((db) =>
    db.query<{ city: string }>("SELECT city FROM customers WHERE org_id = $1 AND name = 'Karachi Foods'", ["org_demo"]),
  );
  expect(rows).toEqual([{ city: "Lahore" }]);
});

// The next two tests try to break the rules, so they need a connection that may write.
// It reaches only this run's own test database, and each attempt is refused.
async function tryToWrite(sql: string): Promise<void> {
  const db = new Client({ connectionString: env.DATABASE_URL });
  db.on("error", (error) => console.error("Test connection dropped:", error.message));
  try {
    await db.connect();
    await db.query(sql);
  } finally {
    await db.end();
  }
}

it("3NF: refuses an order that points at another company's customer", async () => {
  const attempt = tryToWrite(`
    INSERT INTO orders (org_id, order_number, customer_id, order_date)
    SELECT 'org_other', 1, customer_id, '2026-12-01' FROM customers WHERE org_id = 'org_demo' LIMIT 1`);
  await expect(attempt).rejects.toThrow("violates foreign key constraint");
});

it("3NF: refuses to delete a customer who still has orders", async () => {
  const attempt = tryToWrite("DELETE FROM customers WHERE org_id = 'org_demo' AND name = 'Karachi Foods'");
  await expect(attempt).rejects.toThrow("violates foreign key constraint");
});
