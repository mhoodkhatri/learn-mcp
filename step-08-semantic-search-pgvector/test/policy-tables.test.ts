import type { Client } from "pg";
import { expect, it } from "vitest";
import { inTenantTransaction } from "../src/db.ts";
import { describeSchema } from "../src/schema.ts";
import { asConnector, asOwner } from "./owner-db.ts";

/** An embedding we can choose by hand: the first two numbers are given, and all the others are 0. */
const arrow = (first: number, second: number, length = 1024) => JSON.stringify([first, second, ...Array(length - 2).fill(0)]);

const addDocument = (db: Client, orgId: string) => db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'discounts', 'Discounts')", [orgId]);
const addRule = (db: Client, orgId: string, line: number, content: string, embedding: string) =>
  db.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'discounts', $2, $3, $4, 'test')", [orgId, line, content, embedding]);

it("orders one company's rules by meaning, and never shows another company's closer rule", async () => {
  await asOwner(async (db) => {
    await addDocument(db, "org_near");
    await addDocument(db, "org_far");
    await addRule(db, "org_near", 1, "Theirs, an exact match", arrow(1, 0));
    await addRule(db, "org_far", 1, "Mine, further away", arrow(0, 1));
    await addRule(db, "org_far", 2, "Mine, closer", arrow(4, 3));
  });

  // No org_id in this query, on purpose: only the policy keeps the other company's rule out.
  const nearest = (db: Client) =>
    db.query("SELECT content, round((embedding <=> $1)::numeric, 2)::float AS distance FROM policy_passages ORDER BY embedding <=> $1 LIMIT 3", [arrow(1, 0)]).then(({ rows }) => rows);
  expect(await asConnector((db) => inTenantTransaction(db, "org_far", nearest))).toEqual([
    { content: "Mine, closer", distance: 0.2 },
    { content: "Mine, further away", distance: 1 },
  ]);
});

it("refuses an embedding that doesn't have exactly 1,024 numbers", async () => {
  await asOwner((db) => addDocument(db, "org_length"));
  await expect(asOwner((db) => addRule(db, "org_length", 1, "Too short", arrow(1, 0, 768)))).rejects.toThrow("expected 1024 dimensions, not 768");
});

it("refuses a rule whose document belongs to another company", async () => {
  await asOwner((db) => addDocument(db, "org_with_document"));
  await expect(asOwner((db) => addRule(db, "org_without_document", 1, "Lost rule", arrow(1, 0)))).rejects.toThrow("violates foreign key constraint");
});

it("describes every sample product, and refuses an embedding that doesn't say which model made it", async () => {
  const { rows } = await asOwner((db) => db.query("SELECT count(*) AS products, count(description) AS described, count(DISTINCT description) AS different FROM products WHERE org_id = 'org_demo'"));
  expect(rows).toEqual([{ products: 14, described: 14, different: 14 }]);
  const change = asOwner((db) => db.query("UPDATE products SET description_embedding = $1 WHERE org_id = 'org_demo'", [arrow(1, 0)]));
  await expect(change).rejects.toThrow("embedding_has_text_and_model");
});

it("names the new column type for the model", async () => {
  const { tables } = await asConnector((db) => inTenantTransaction(db, "org_demo", (each) => describeSchema(each, "org_demo")));
  expect(tables.find(({ table }) => table === "products")?.columns).toContainEqual({ name: "description_embedding", type: "vector" });
});
