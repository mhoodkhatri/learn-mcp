import { beforeAll, expect, it } from "vitest";
import { copySampleData } from "../scripts/seed-company.ts";
import { callToolAs, signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { asOwner } from "./owner-db.ts";

// One signed-in user whose company has the sample sales: 120 orders worth Rs 2,375,290.
let user: TestUser;
beforeAll(async () => {
  user = await signUpAndConnect("Orders Tester");
  await asOwner((db) => copySampleData(db, user.orgId));
}, 120_000);

const list = (args: Record<string, unknown> = {}) => callToolAs(user, "list_orders", args);
const summarize = (args: Record<string, unknown>) => callToolAs(user, "get_sales_summary", args);

it("pages through every order once, newest first", async () => {
  const pages = [(await list({ limit: 50 })).data];
  while (pages.at(-1).next_cursor && pages.length < 10) pages.push((await list({ limit: 50, cursor: pages.at(-1).next_cursor })).data);

  expect(pages.map((page) => page.orders.length)).toEqual([50, 50, 20]);
  const orders = pages.flatMap((page) => page.orders) as { order_number: number; order_date: string; total: number }[];
  expect(new Set(orders.map((order) => order.order_number)).size).toBe(120); // no repeats, no gaps
  expect(orders.map((order) => order.order_date)).toEqual(orders.map((order) => order.order_date).sort().reverse());
  // The totals describe all matching orders, on every page.
  expect(pages.every((page) => page.matching.orders === 120 && page.matching.revenue === 2_375_290)).toBe(true);
  expect(orders.reduce((sum, order) => sum + order.total, 0)).toBe(2_375_290);
});

it("doesn't repeat or skip orders when a new one arrives between two pages", async () => {
  const before = (await list({ limit: 6 })).data.orders;
  const first = (await list({ limit: 3 })).data;
  const added = [user.orgId, 999_999];
  await asOwner((db) => db.query("INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT $1, $2, min(customer_id), '2026-12-31' FROM customers WHERE org_id = $1", added));
  try {
    const second = (await list({ limit: 3, cursor: first.next_cursor })).data;
    expect([...first.orders, ...second.orders]).toEqual(before);
  } finally {
    await asOwner((db) => db.query("DELETE FROM orders WHERE org_id = $1 AND order_number = $2", added));
  }
});

it("filters by customer, product and date together", async () => {
  const { data } = await list({ customer: "KARACHI", product: "rice", from: "2026-01-01", to: "2026-11-30", limit: 50 });
  expect(data.orders.length).toBeGreaterThan(0);
  expect(data.matching.orders).toBe(data.orders.length);
  for (const order of data.orders) {
    expect(order.customer).toBe("Karachi Foods");
    expect(order.items.some((item: { product: string }) => item.product.includes("Rice"))).toBe(true);
    expect(order.order_date >= "2026-01-01" && order.order_date <= "2026-11-30").toBe(true);
  }
});

it("treats % and quotes in a filter as plain text, and finds nothing calmly", async () => {
  for (const customer of ["%", "' OR 1=1 --"]) {
    const { isError, data } = await list({ customer });
    expect(isError).toBe(false);
    expect(data).toMatchObject({ matching: { orders: 0, revenue: 0 }, orders: [], next_cursor: null });
  }
});

it("refuses a made-up cursor, a huge page and dates the wrong way round", async () => {
  const made = await list({ cursor: "page-2" });
  expect(made.isError).toBe(true);
  expect(made.text).toContain("leave cursor out to start from the first page");
  expect((await list({ cursor: btoa('["2026-11-01", "1; DROP TABLE orders"]') })).isError).toBe(true);
  expect((await list({ limit: 5000 })).isError).toBe(true);
  expect((await list({ from: "2026-11-30", to: "2026-11-01" })).text).toContain("Swap the two dates");
});

it("gives the right totals by month, product and customer", async () => {
  const [month, product, customer] = await Promise.all(["month", "product", "customer"].map(async (group_by) => (await summarize({ group_by, limit: 50 })).data));
  // Worked out from the spreadsheet file with a separate script in step 05, not with our SQL.
  expect(month.rows.slice(0, 2)).toMatchObject([{ name: "2026-11", revenue: 152_830 }, { name: "2026-10", revenue: 205_135 }]);
  expect(product.rows[0]).toMatchObject({ name: "Basmati Rice 5kg", revenue: 742_350 });
  expect(customer.rows.slice(0, 2)).toMatchObject([{ name: "City Mart", revenue: 364_970 }, { name: "Karachi Foods", revenue: 296_680 }]);
  // However we group them, the rows must add up to the same total.
  for (const { total, rows } of [month, product, customer]) {
    expect(total).toMatchObject({ orders: 120, revenue: 2_375_290 });
    expect(rows.reduce((sum: number, row: { revenue: number }) => sum + row.revenue, 0)).toBe(2_375_290);
  }
});

it("says when rows were left out, but still totals everything", async () => {
  const { data } = await summarize({ group_by: "customer", limit: 3 });
  expect(data.rows).toHaveLength(3);
  expect(data.more_rows).toBe(true);
  expect(data.total.revenue).toBe(2_375_290);
});

it("keeps a full page small enough for the model", async () => {
  const { text } = await list({ limit: 50 });
  // Roughly four characters make one token, so this is about 6,000 tokens for the biggest page allowed.
  expect(text.length).toBeLessThan(24_000);
});
