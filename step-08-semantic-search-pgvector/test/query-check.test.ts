/// <reference types="vite/types/importMeta.d.ts" />
import type { Client } from "pg";
import { beforeAll, expect, it } from "vitest";
import { loadCompany } from "../scripts/embed-policies.ts";
import { copySampleData } from "../scripts/seed-company.ts";
import { compareDesigns, comparisonSchema } from "../src/compare.ts";
import { createOrder } from "../src/create-order.ts";
import { forTenant } from "../src/db.ts";
import { testEmbedder } from "../src/embeddings.ts";
import { listOrders } from "../src/orders.ts";
import { answerQuestion, questionSchema } from "../src/questions.ts";
import { describeSchema } from "../src/schema.ts";
import { findProducts, searchPolicies, understand } from "../src/search.ts";
import { groupBySchema, summarizeSales } from "../src/summary.ts";
import { asOwner } from "./owner-db.ts";
import { addOneSale } from "./two-companies.ts";
import { tenantFor } from "./tenant-for.ts";

// Row-level security hides a query's mistakes. If a query forgets its company, the policy still removes the other
// company's rows, and every answer looks right. So here we take the policy away and look at the queries alone.

const ME = "org_query_check"; // one sale; the demo company and org_neighbour have 120 orders each
beforeAll(async () => {
  await asOwner(async (db) => {
    await copySampleData(db, "org_neighbour");
    await addOneSale(db, ME);
    // The same rule in both companies, so a search that forgets its company would find two.
    const rules = { documentId: "discounts", title: "Discounts", rules: [{ line: 3, content: "At most 5% off" }] };
    await loadCompany(db, "org_neighbour", [rules], testEmbedder);
    await loadCompany(db, ME, [rules], testEmbedder);
  });
}, 120_000);

const period = { from: "2026-01-01", to: "2026-12-31" };
const newOrder = (customer: string, product: string) => (db: Client) => createOrder(db, ME, { customer, items: [{ product, quantity: 1 }], order_date: "2026-12-01" });

// Every query of every sales tool.
const runs: [name: string, run: (db: Client) => Promise<unknown>][] = [
  ...questionSchema.options.map((question) => [question, (db) => answerQuestion(db, ME, { question, limit: 50 })] as (typeof runs)[number]),
  ...groupBySchema.options.map((group_by) => [`summary by ${group_by}`, (db) => summarizeSales(db, ME, { group_by, ...period, limit: 50 })] as (typeof runs)[number]),
  ...comparisonSchema.options.map((question) => [`compare ${question}`, (db) => compareDesigns(db, ME, question)] as (typeof runs)[number]),
  ["list_orders", (db) => listOrders(db, ME, { limit: 50 }, null)],
  ["list_orders with filters", (db) => listOrders(db, ME, { ...period, customer: "a", product: "a", limit: 50 }, ["2026-12-31", 1])],
  ["search_sales_policy", async (db) => searchPolicies(db, ME, await understand(testEmbedder, "How much discount?"))],
  ["find_products", async (db) => findProducts(db, ME, await understand(testEmbedder, "washing clothes"))],
  ["find_products by size", async (db) => findProducts(db, ME, await understand(testEmbedder, "the 950g pack"))],
  ["describe_schema", (db) => describeSchema(db, ME)],
  ["create_order", newOrder("Bilal Only Shop", "Jute Bag")],
  ["create_order, unknown customer", newOrder("City Mart", "Jute Bag")],
  ["create_order, unknown product", newOrder("Bilal Only Shop", "Basmati Rice 5kg")],
];

const TABLES = /\b(customers|categories|products|orders|order_items|flat_sales|policy_documents|policy_passages)\b/;

/** Runs a tool's code, notes every query it sends, and undoes anything it saved. An error's text counts as an answer. */
async function answerOf(db: Client, run: (db: Client) => Promise<unknown>) {
  const queries: { sql: string; values: unknown[] }[] = [];
  const noting = new Proxy(db, {
    get: (target, key) =>
      key !== "query"
        ? Reflect.get(target, key)
        : (sql: string, values: unknown[] = []) => {
            queries.push({ sql, values });
            return target.query(sql, values);
          },
  });
  await db.query("SAVEPOINT run");
  const answer = await run(noting).catch((error: Error) => error.message);
  await db.query("ROLLBACK TO run");
  return { answer, queries };
}

it.each(runs)("names the company itself in every query: %s", async (_name, run) => {
  const [guarded, bare] = await Promise.all([
    forTenant(tenantFor(ME), (db) => answerOf(db, run), "READ WRITE"),
    // The owner skips every policy, so here only the query's own filter keeps the companies apart.
    asOwner(async (db) => {
      await db.query("BEGIN");
      const result = await answerOf(db, run);
      await db.query("ROLLBACK");
      return result;
    }),
  ]);
  expect(bare.answer).toEqual(guarded.answer);

  // And each query that reads or writes a business table must compare org_id with the company, sent as $1.
  const business = bare.queries.filter(({ sql }) => TABLES.test(sql));
  expect(business.length).toBeGreaterThan(0);
  for (const { sql, values } of business) {
    expect(sql).toMatch(/\borg_id = \$1/);
    expect(values[0]).toBe(ME);
  }
});

it("opens connections and sets the company in one file only, and only for one transaction", () => {
  const files = import.meta.glob<string>("../src/*.ts", { query: "?raw", import: "default", eager: true });
  const having = (text: RegExp) => Object.keys(files).filter((file) => text.test(files[file]));
  expect(Object.keys(files).length).toBeGreaterThan(10);
  expect(having(/new (Client|Pool)\b/)).toEqual(["../src/db.ts"]);
  expect(having(/set_config|SET (LOCAL|SESSION|ROLE)/i)).toEqual(["../src/db.ts"]);
  // The last value, true, means "for this transaction only".
  expect(files["../src/db.ts"].match(/set_config\(.*?\)/g)).toEqual(["set_config('app.tenant_id', $1, true)"]);
});
