import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, expect, it } from "vitest";
import { copySampleData } from "../scripts/seed-company.ts";
import { createOrder } from "../src/create-order.ts";
import { forTenant } from "../src/db.ts";
import { callToolAs, signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { asOwner } from "./owner-db.ts";
import { tenantFor } from "./tenant-for.ts";

// Ayesha's company has the sample sales. Bilal's company is empty.
let ayesha: TestUser;
let bilal: TestUser;
beforeAll(async () => {
  [ayesha, bilal] = await Promise.all([signUpAndConnect("Ayesha"), signUpAndConnect("Bilal")]);
  await asOwner((db) => copySampleData(db, ayesha.orgId));
}, 120_000);

const order = (args: Record<string, unknown>, user = ayesha) => callToolAs(user, "create_order", args);
const rice = { product: "Basmati Rice 5kg", quantity: 2 };

/** How many orders and order lines Ayesha's company has. */
const count = async () => {
  const { rows } = await asOwner((db) =>
    db.query<{ orders: number; lines: number }>(
      "SELECT (SELECT count(*) FROM orders WHERE org_id = $1) AS orders, (SELECT count(*) FROM order_items WHERE org_id = $1) AS lines",
      [ayesha.orgId],
    ),
  );
  return rows[0];
};

it("lets an ordinary member save an order, at today's prices", async () => {
  await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(ayesha.userId, ayesha.orgId).run();
  const { isError, data } = await order({ customer: "karachi foods", items: [rice, { product: "sunflower oil 1L", quantity: 3 }], order_date: "2026-12-01" });

  expect(isError).toBe(false);
  expect(data).toMatchObject({ order_number: 1121, order_date: "2026-12-01", customer: "Karachi Foods" });
  expect(data.items).toContainEqual({ product: "Sunflower Oil 1L", quantity: 3, unit_price: 700, line_total: 2100 });
  expect(data.total).toBe(data.items[0].line_total + data.items[1].line_total);

  // The list tool sees the same order.
  const { data: listed } = await callToolAs(ayesha, "list_orders", { from: "2026-12-01", to: "2026-12-01" });
  expect(listed.orders).toMatchObject([{ order_number: 1121, customer: "Karachi Foods", total: data.total, product_count: 2 }]);
});

it("keeps the price of the day, even when the product's price changes later", async () => {
  const { data } = await order({ customer: "City Mart", items: [{ product: "White Sugar 1kg", quantity: 1 }], order_date: "2026-12-02" });
  await asOwner((db) => db.query("UPDATE products SET current_price = current_price + 100 WHERE org_id = $1 AND name = 'White Sugar 1kg'", [ayesha.orgId]));
  const { data: listed } = await callToolAs(ayesha, "list_orders", { from: "2026-12-02", to: "2026-12-02" });
  expect(listed.orders[0].items).toEqual([{ product: "White Sugar 1kg", quantity: 1, unit_price: data.items[0].unit_price }]);
});

it("keeps nothing when saving the lines fails halfway", async () => {
  const before = await count();
  // A database that breaks at the worst moment: the order is in, its lines are not.
  const breaking = (db: Client) =>
    new Proxy(db, {
      get: (target, key) =>
        key !== "query"
          ? Reflect.get(target, key)
          : (sql: string, values?: unknown[]) => (sql.includes("INSERT INTO order_items") ? Promise.reject(new Error("the power went out")) : target.query(sql, values)),
    });
  await expect(forTenant(tenantFor(ayesha.orgId, ayesha.userId), (db) => createOrder(breaking(db), ayesha.orgId, { customer: "City Mart", items: [rice] }), "READ WRITE")).rejects.toThrow("the power went out");
  expect(await count()).toEqual(before);
});

it("explains what to fix, and saves nothing", async () => {
  const before = await count();
  const cases: [args: Record<string, unknown>, message: string][] = [
    [{ customer: "Karachi Food", items: [rice] }, "Karachi Foods"], // a typo gets the closest names
    [{ customer: "City Mart", items: [{ product: "Basmati Rice", quantity: 1 }] }, "Basmati Rice 5kg"],
    [{ customer: "City Mart", items: [rice, { product: "BASMATI RICE 5KG", quantity: 1 }] }, "listed twice"],
    [{ customer: "City Mart", items: [rice], order_date: "2999-01-01" }, "in the future"],
  ];
  const replies = await Promise.all(cases.map(([args]) => order(args)));
  replies.forEach((reply, i) => {
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("The order was not saved.");
    expect(reply.text).toContain(cases[i][1]);
  });
  expect(await count()).toEqual(before);
});

it("refuses bad quantities, empty orders, and any price or company sent by the model", async () => {
  const before = await count();
  const replies = await Promise.all(
    [
      { customer: "City Mart", items: [] },
      { customer: "City Mart", items: [{ ...rice, quantity: 0 }] },
      { customer: "City Mart", items: [{ ...rice, quantity: -5 }] },
      { customer: "City Mart", items: [{ ...rice, quantity: 1.5 }] },
      { customer: "City Mart", items: [{ ...rice, unit_price: 1 }] },
      { customer: "City Mart", items: [rice], org_id: bilal.orgId },
    ].map((args) => order(args)),
  );
  expect(replies.map((reply) => reply.isError)).toEqual([true, true, true, true, true, true]);
  expect(await count()).toEqual(before);
});

it("gives different numbers to orders made at the same moment", async () => {
  const replies = await Promise.all([1, 2, 3, 4].map((quantity) => order({ customer: "City Mart", items: [{ ...rice, quantity }] })));
  expect(replies.map((reply) => reply.isError)).toEqual([false, false, false, false]);
  const numbers = replies.map((reply) => reply.data.order_number).sort();
  expect(numbers).toEqual([numbers[0], numbers[0] + 1, numbers[0] + 2, numbers[0] + 3]);
});

it("treats another company's customer exactly like one that doesn't exist", async () => {
  const [real, madeUp] = await Promise.all([order({ customer: "City Mart", items: [rice] }, bilal), order({ customer: "No Such Shop", items: [rice] }, bilal)]);
  expect(real.isError).toBe(true);
  // The same words, apart from the name Bilal typed himself.
  expect(real.text.replace("City Mart", "X")).toBe(madeUp.text.replace("No Such Shop", "X"));
});
