import { Client } from "pg";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { copySampleData } from "../scripts/seed-company.ts";
import { readFromDb } from "../src/db.ts";

// Copying needs a connection that may write. It reaches only this run's own test database.
async function copyInto(orgId: string) {
  const db = new Client({ connectionString: env.DATABASE_URL });
  db.on("error", (error) => console.error("Test connection dropped:", error.message));
  try {
    await db.connect();
    return await copySampleData(db, orgId);
  } finally {
    await db.end();
  }
}

async function revenueOf(orgId: string) {
  const { rows } = await readFromDb((db) =>
    db.query<{ revenue: number }>("SELECT sum(unit_price * quantity)::int AS revenue FROM order_items WHERE org_id = $1", [orgId]),
  );
  return rows[0].revenue;
}

it("copies every sample row into a new company and leaves the demo company as it was", async () => {
  const copied = await copyInto("org_new");
  expect(copied).toEqual({ "staging.flat_sales": 269, customers: 12, categories: 5, products: 14, orders: 120, order_items: 273 });
  expect(await revenueOf("org_new")).toBe(2_375_290);
  expect(await revenueOf("org_demo")).toBe(2_375_290);
});

it("refuses to copy into a company that already has data", async () => {
  await expect(copyInto("org_demo")).rejects.toThrow("already has data");
});
