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
