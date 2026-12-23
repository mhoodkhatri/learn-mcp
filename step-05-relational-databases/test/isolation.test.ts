import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { copySampleData } from "../scripts/seed-company.ts";
import { callToolAs, signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { writeToTestDb } from "./write-db.ts";

// Two companies. Ayesha's has the sample sales. Bilal's has one sale of its own: 2 bags at Rs 50.
let ayesha: TestUser;
let bilal: TestUser;
beforeAll(async () => {
  ayesha = await signUpAndConnect("Ayesha");
  bilal = await signUpAndConnect("Bilal");
  await writeToTestDb(async (db) => {
    await copySampleData(db, ayesha.orgId);
    const org = [bilal.orgId];
    await db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Bilal Only Shop', 'only@bilal.example.com', 'Gwadar')", org);
    await db.query("INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Bags')", org);
    await db.query("INSERT INTO products (org_id, product_id, category_id, name, current_price) VALUES ($1, 1, 1, 'Jute Bag', 50)", org);
    await db.query("INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date) VALUES ($1, 1, 1, 1, '2026-11-15')", org);
    await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 2, 50)", org);
  });
}, 120_000);

it("answers all ten questions from the caller's own company only", async () => {
  const questions = [
    "monthly_revenue", "top_products", "best_customers", "revenue_by_category", "revenue_by_city",
    "average_order_value", "biggest_orders", "customers_who_stopped", "bought_together", "price_changes",
  ];
  // All ten at once, because each one connects to Neon, which is slow from a laptop.
  const replies = await Promise.all(questions.map((question) => callToolAs(bilal, "answer_business_question", { question })));
  const answers = Object.fromEntries(replies.map(({ data }) => [data.question, data.rows]));
  // Bilal's one sale, and nothing of Ayesha's 120 orders.
  expect(answers).toEqual({
    monthly_revenue: [{ month: "2026-11", revenue: 100, orders: 1 }],
    top_products: [{ product: "Jute Bag", category: "Bags", units_sold: 2, revenue: 100 }],
    best_customers: [{ customer: "Bilal Only Shop", city: "Gwadar", orders: 1, revenue: 100 }],
    revenue_by_category: [{ category: "Bags", revenue: 100 }],
    revenue_by_city: [{ city: "Gwadar", customers: 1, revenue: 100 }],
    average_order_value: [{ orders: 1, average_order: 100, smallest_order: 100, biggest_order: 100 }],
    biggest_orders: [{ order_number: 1, order_date: "2026-11-15", customer: "Bilal Only Shop", total: 100 }],
    customers_who_stopped: [],
    bought_together: [],
    price_changes: [],
  });
});

it("ignores a company ID sent as tool input", async () => {
  const { data } = await callToolAs(bilal, "answer_business_question", { question: "best_customers", org_id: ayesha.orgId, orgId: ayesha.orgId });
  expect(data.rows).toEqual([expect.objectContaining({ customer: "Bilal Only Shop" })]);
});

it("keeps the other two tools inside the caller's company too", async () => {
  const schema = await callToolAs(bilal, "describe_schema");
  expect(schema.data.tables.map((t: { your_rows: number }) => t.your_rows)).toEqual([1, 1, 1, 1, 1]);

  // Bilal has no old spreadsheet, so he must see none of Ayesha's.
  const compared = await callToolAs(bilal, "compare_designs");
  expect(compared.data).toMatchObject({ flat_total: 0, normalized_total: 100 });
  expect(compared.data.anomalies).toMatchObject({ customers_with_several_cities: [], crowded_rows: 0 });
  expect(compared.text).not.toContain("Karachi Foods");
});

it("lets a company admin list the company's members", async () => {
  const { isError, data } = await callToolAs(ayesha, "list_company_members");
  expect(isError).toBe(false);
  expect(data.members).toEqual([expect.objectContaining({ name: "Ayesha", email: ayesha.email, role: "admin" })]);
});

it("refuses the admin tool to a member, with a clear 403-style error", async () => {
  // Demote Bilal to member in his company. The role is read from the database on every call,
  // so this applies to his very next request, with the token he already has.
  await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(bilal.userId, bilal.orgId).run();

  const { isError, text, data } = await callToolAs(bilal, "list_company_members");
  expect(isError).toBe(true);
  expect(text).toContain("Forbidden (403)");
  expect(data).toBeUndefined();
});
