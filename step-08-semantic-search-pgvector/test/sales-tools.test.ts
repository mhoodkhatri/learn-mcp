import { exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { copySampleData } from "../scripts/seed-company.ts";
import { callToolAs, signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { asOwner } from "./owner-db.ts";

// One signed-in user whose company has the sample sales.
let user: TestUser;
beforeAll(async () => {
  user = await signUpAndConnect("Sales Tester");
  await asOwner((db) => copySampleData(db, user.orgId));
}, 120_000);

const ask = (args: Record<string, unknown>) => callToolAs(user, "answer_business_question", args);

// The expected answers were worked out from the spreadsheet file with a separate script, not with our SQL.
it("gives the right answer to each of the seven questions", async () => {
  const questions = [
    "revenue_by_category", "revenue_by_city", "average_order_value", "biggest_orders", "customers_who_stopped", "bought_together", "price_changes",
  ];
  // All seven at once, because each one connects to Neon, which is slow from a laptop.
  const replies = await Promise.all(questions.map((question) => ask({ question })));
  const answers = Object.fromEntries(replies.map(({ data }) => [data.question, data.rows]));
  const first = (question: string, count = 1) => answers[question].slice(0, count);

  expect(first("revenue_by_category")).toEqual([{ category: "Groceries", revenue: 1_376_800 }]);
  expect(first("revenue_by_city")).toMatchObject([{ city: "Lahore", revenue: 743_820 }]);
  expect(first("average_order_value")).toEqual([{ orders: 120, average_order: 19_794, smallest_order: 285, biggest_order: 95_920 }]);
  expect(first("biggest_orders")).toEqual([{ order_number: 1100, order_date: "2026-09-23", customer: "Al-Noor General Store", total: 95_920 }]);
  const stopped = first("customers_who_stopped", 50);
  expect(stopped.map((row: { customer: string }) => row.customer).sort()).toEqual([
    "Al-Noor General Store", "Data Darbar Foods", "Family Grocers", "Quetta Corner Shop", "Zam Zam Kiryana",
  ]);
  expect(first("bought_together")).toEqual([{ product_1: "Butter Biscuits 12 pack", product_2: "Mineral Water 1.5L", orders_together: 9 }]);
  expect(first("price_changes", 50)).toEqual([
    { product: "Sunflower Oil 1L", price: 620, first_sold: "2025-12-02", last_sold: "2026-06-18" },
    { product: "Sunflower Oil 1L", price: 700, first_sold: "2026-07-20", last_sold: "2026-11-28" },
  ]);
});

it("answers for one month only, and says which dates the data covers", async () => {
  const { data } = await callToolAs(user, "get_sales_summary", { group_by: "customer", from: "2026-11-01", to: "2026-11-30", limit: 2 });
  expect(data.rows).toMatchObject([{ name: "Hassan Super Store", revenue: 50_000 }, { name: "Karachi Foods", revenue: 44_920 }]);
  expect(data.more_rows).toBe(true);
  expect(data.sales_data).toEqual({ first_order: "2025-12-01", latest_order: "2026-11-28" });
});

it("refuses anything that isn't on the list, including SQL", async () => {
  for (const args of [
    { question: "SELECT * FROM customers" },
    { question: "best_customers" }, // moved to get_sales_summary
    { question: "biggest_orders", from: "last month" },
    { question: "biggest_orders", limit: 5000 },
    { question: "biggest_orders", from: "2026-11-30", to: "2026-11-01" },
  ]) {
    expect((await ask(args)).isError).toBe(true);
  }
});

it("describes the five tables with their real columns and keys", async () => {
  const { data } = await callToolAs(user, "describe_schema");
  const orders = data.tables.find((t: { table: string }) => t.table === "orders");
  expect(data.tables).toHaveLength(5);
  expect(orders.your_rows).toBe(120);
  expect(orders.columns).toContainEqual({ name: "order_date", type: "date" });
  expect(orders.keys).toContain("PRIMARY KEY (org_id, order_id)");
  expect(orders.keys).toContain("FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)");
});

it("shows where the old spreadsheet goes wrong", async () => {
  const byCity = (await callToolAs(user, "compare_designs")).data;
  expect(byCity).toMatchObject({ flat_total: 2_300_880, normalized_total: 2_375_290 });
  expect(byCity.differences).toContainEqual({ name: "Lahore", flat: 508_640, normalized: 743_820 });
  expect(byCity.anomalies.crowded_rows).toBe(4);
  expect(byCity.anomalies.customers_with_several_cities).toMatchObject([
    { customer: "Karachi Foods", city_in_normalized_tables: "Lahore", cities_in_flat_table: [{ city: "Karachi" }, { city: "Lahore" }] },
  ]);

  const byProduct = (await callToolAs(user, "compare_designs", { question: "revenue_by_product" })).data;
  expect(byProduct.differences).toContainEqual({ name: "Laundry Detergent 2kg; Hand Wash 500ml", flat: 0, normalized: 0 });
});

it("marks every tool as read-only except the ones that change something", async () => {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${user.token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const line = (await response.text()).split("\n").find((text) => text.startsWith("data: "));
  const { tools } = JSON.parse(line!.slice("data: ".length)).result as { tools: { name: string; annotations: Record<string, boolean> }[] };
  expect(tools.map((tool) => tool.name).sort()).toEqual(["add_policy_document", "answer_business_question", "compare_designs", "create_order", "describe_schema", "find_products", "get_company_settings", "get_sales_summary", "invite_member", "list_company_members", "list_my_companies", "list_orders", "remove_member", "search_sales_policy", "update_company_settings"]);
  expect(tools.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => tool.name)).toEqual(["add_policy_document", "create_order", "update_company_settings", "invite_member", "remove_member"]);
  expect(tools.find((tool) => tool.name === "create_order")!.annotations).toMatchObject({ destructiveHint: false, idempotentHint: false });
});
