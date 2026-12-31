import type { Client } from "pg";
import { expect, it } from "vitest";
import { loadCompany } from "../scripts/embed-policies.ts";
import { copySampleData } from "../scripts/seed-company.ts";
import { testEmbedder, type Embedder } from "../src/embeddings.ts";
import { asOwner } from "./owner-db.ts";

const document = (...rules: string[]) => ({ documentId: "returns", title: "Returns", rules: rules.map((content, i) => ({ line: i + 3, content })) });
const rulesOf = (db: Client, orgId: string) =>
  db.query("SELECT line, content, embedding_model FROM policy_passages WHERE org_id = $1 ORDER BY line", [orgId]).then(({ rows }) => rows);

it("loads a company's rules, replaces them with a new version, and leaves another company's alone", async () => {
  await asOwner(async (db) => {
    await loadCompany(db, "org_loader", [document("Old rule one", "Old rule two")], testEmbedder);
    await loadCompany(db, "org_neighbour", [document("Neighbour's rule")], testEmbedder);
    expect(await loadCompany(db, "org_loader", [document("New rule")], testEmbedder)).toEqual({ rules: 1, products: 0 });

    expect(await rulesOf(db, "org_loader")).toEqual([{ line: 3, content: "New rule", embedding_model: "test-lexicon" }]);
    expect(await rulesOf(db, "org_neighbour")).toEqual([{ line: 3, content: "Neighbour's rule", embedding_model: "test-lexicon" }]);
  });
});

it("keeps the old version when saving the new one fails", async () => {
  await asOwner(async (db) => {
    await loadCompany(db, "org_careful", [document("Good rule")], testEmbedder);
    // Line 0 is not allowed, so Postgres refuses the new version after the old rules were deleted.
    const broken = { ...document("Broken rule"), rules: [{ line: 0, content: "Broken rule" }] };
    await expect(loadCompany(db, "org_careful", [broken], testEmbedder)).rejects.toThrow("policy_passages_line_check");
    expect(await rulesOf(db, "org_careful")).toMatchObject([{ content: "Good rule" }]);
  });
});

it("embeds each product once, and again only when the model changes", async () => {
  await asOwner(async (db) => {
    await copySampleData(db, "org_products");
    expect(await loadCompany(db, "org_products", [], testEmbedder)).toEqual({ rules: 0, products: 14 });
    expect(await loadCompany(db, "org_products", [], testEmbedder)).toEqual({ rules: 0, products: 0 });
    const newer: Embedder = { model: "newer-model", embed: testEmbedder.embed };
    expect(await loadCompany(db, "org_products", [], newer)).toEqual({ rules: 0, products: 14 });
  });
});
