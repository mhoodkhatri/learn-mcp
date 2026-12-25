import type { Client } from "pg";
import { copySampleData } from "../scripts/seed-company.ts";
import { signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { asOwner } from "./owner-db.ts";

/** Gives a company one sale: 2 bags at Rs 50. Its IDs are the same as IDs in the sample data, on purpose. */
export async function addOneSale(db: Client, orgId: string) {
  const org = [orgId];
  await db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Bilal Only Shop', 'only@bilal.example.com', 'Gwadar')", org);
  await db.query("INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Bags')", org);
  await db.query("INSERT INTO products (org_id, product_id, category_id, name, current_price) VALUES ($1, 1, 1, 'Jute Bag', 50)", org);
  await db.query("INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date) VALUES ($1, 1, 1, 1, '2026-11-15')", org);
  await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 2, 50)", org);
}

/** Two companies. Ayesha's has the sample sales. Bilal's has one sale of its own. */
export async function twoCompanies(): Promise<{ ayesha: TestUser; bilal: TestUser }> {
  const [ayesha, bilal] = await Promise.all([signUpAndConnect("Ayesha"), signUpAndConnect("Bilal")]);
  await asOwner(async (db) => {
    await copySampleData(db, ayesha.orgId);
    await addOneSale(db, bilal.orgId);
  });
  return { ayesha, bilal };
}
