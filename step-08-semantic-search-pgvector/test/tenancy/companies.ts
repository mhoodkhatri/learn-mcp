import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { makeDedicated } from "../../scripts/set-tier.ts";
import { TEST_MODEL, testEmbedder } from "../../src/embeddings.ts";
import { toVector } from "../../src/policies.ts";
import { signUpAndConnect, type TestUser } from "../auth-helpers.ts";
import { asOwner, asRetailerOwner } from "../owner-db.ts";

/** A company with marked data: every name, address and price in it belongs to this company and no other. */
export interface Company extends TestUser {
  name: string;
  price: number;
  /** Everything that would give this company away if another company saw it. */
  secrets: string[];
}

/** One customer, product, order, spreadsheet row, settings row and policy rule. The IDs are 1 in every company, so a guessed ID always exists. */
async function addMarkedData(db: Client, { orgId, name, price }: Company) {
  const run = (sql: string, ...values: unknown[]) => db.query(sql, [orgId, ...values]);
  await run("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, $2, $3, $4)", `${name} Hidden Shop`, `shop@${name}.test`, `${name} City`);
  await run("INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, $2)", `${name} Hidden Goods`);
  const [rule, grain] = (await testEmbedder.embed([`${name} Hidden Rule`, `${name} Hidden Grain`])).map(toVector);
  await run("INSERT INTO products VALUES ($1, 1, 1, $2, $3, $4, $5, $6)", `${name} Hidden Rice`, price, `${name} Hidden Grain`, grain, TEST_MODEL);
  await run("INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date) VALUES ($1, 1, 1, 1, '2026-11-15')");
  await run("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 1, $2)", price);
  await run(
    `INSERT INTO staging.flat_sales (org_id, sheet_row, order_number, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
     VALUES ($1, 1, 1, '2026-11-15', $2, $3, $4, $5, $6, $7, '1')`,
    `${name} Hidden Shop`, `shop@${name}.test`, `${name} City`, `${name} Hidden Rice`, `${name} Hidden Goods`, String(price),
  );
  await run("INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold) VALUES ($1, 'PKR', 1, $2)", price);
  await run("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'discounts', $2)", `${name} Hidden Discounts`);
  await run("INSERT INTO policy_passages VALUES ($1, 'discounts', 1, $2, $3, $4)", `${name} Hidden Rule`, rule, TEST_MODEL);
}

/**
 * Three companies. Ayesha's is in the shared database. Rashid's has a database of its own.
 * Xenia's rows are in BOTH databases, so whoever attacks, another company's rows are always in the same tables.
 */
export async function threeCompanies(): Promise<{ ayesha: Company; rashid: Company; xenia: Company }> {
  const make = async (name: string, price: number): Promise<Company> => {
    const user = await signUpAndConnect(name);
    return { ...user, name, price, secrets: [user.orgId, user.email, `${name}'s company`, `${name} Hidden Shop`, `shop@${name}.test`, `${name} City`, `${name} Hidden Goods`, `${name} Hidden Rice`, `${name} Hidden Grain`, `${name} Hidden Discounts`, `${name} Hidden Rule`, String(price)] };
  };
  const [ayesha, rashid, xenia] = await Promise.all([make("Ayesha", 71013), make("Rashid", 82027), make("Xenia", 93041)]);
  await asOwner(async (db) => {
    await makeDedicated(db, rashid.orgId, "HYPERDRIVE_RETAILER");
    await addMarkedData(db, ayesha);
    await addMarkedData(db, xenia);
  });
  await asRetailerOwner(async (db) => {
    await addMarkedData(db, rashid);
    await addMarkedData(db, xenia);
  });
  return { ayesha, rashid, xenia };
}

/** Every table that holds company data and that the server's own login may read. */
export const TABLES = ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales", "company_settings", "policy_documents", "policy_passages"];

/** Everything saved for one company, in both databases and in the sign-in database, as one text. Equal texts mean nothing changed. */
export async function everythingOf({ orgId }: Company): Promise<string> {
  const rows = async (db: Client) =>
    (await db.query(TABLES.map((table) => `SELECT '${table}' AS name, coalesce(json_agg(t ORDER BY t::text), '[]')::text AS rows FROM ${table} t WHERE org_id = $1`).join(" UNION ALL "), [orgId])).rows;
  const people = ["member", "invitation"].map((table) => env.AUTH_DB.prepare(`SELECT * FROM ${table} WHERE organizationId = ? ORDER BY id`).bind(orgId));
  const [shared, dedicated, signIn] = await Promise.all([asOwner(rows), asRetailerOwner(rows), env.AUTH_DB.batch(people)]);
  return JSON.stringify([shared, dedicated, signIn.map(({ results }) => results)]);
}
