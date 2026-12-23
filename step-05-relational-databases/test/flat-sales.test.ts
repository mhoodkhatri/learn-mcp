import { expect, it } from "vitest";
import { readFromDb } from "../src/db.ts";

it("loads a full year of sales, with orders in all 12 months", async () => {
  const { rows } = await readFromDb((db) =>
    db.query<{ months: number }>(
      "SELECT count(DISTINCT date_trunc('month', order_date))::int AS months FROM staging.flat_sales WHERE org_id = $1",
      ["org_demo"],
    ),
  );
  expect(rows[0].months).toBe(12);
});

it("has some cells that hold several products, which breaks first normal form", async () => {
  const { rows } = await readFromDb((db) =>
    db.query<{ product_name: string; quantity: string }>(
      "SELECT product_name, quantity FROM staging.flat_sales WHERE org_id = $1 AND product_name LIKE '%;%'",
      ["org_demo"],
    ),
  );
  expect(rows.length).toBeGreaterThan(0);
  // Every product in the cell needs its own quantity, or the row couldn't be split later.
  for (const row of rows) expect(row.quantity.split("; ")).toHaveLength(row.product_name.split("; ").length);
});

it("gives exactly one customer two different cities, the mistake the new design must fix", async () => {
  const { rows } = await readFromDb((db) =>
    db.query<{ customer_name: string }>(
      `SELECT customer_name FROM staging.flat_sales WHERE org_id = $1
       GROUP BY customer_name HAVING count(DISTINCT customer_city) > 1`,
      ["org_demo"],
    ),
  );
  expect(rows).toEqual([{ customer_name: "Karachi Foods" }]);
});
