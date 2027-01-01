import type { Client } from "pg";
import { expect, it } from "vitest";
import { inTenantTransaction } from "../src/db.ts";
import { type Asked, searchPolicies } from "../src/search.ts";
import { asConnector, asOwner } from "./owner-db.ts";

/** An embedding we can choose by hand: two numbers, and then only zeros. */
const arrow = (first: number, second: number) => JSON.stringify([first, second, ...Array<number>(1022).fill(0)]);

it("still finds a small company's rule when many closer rules belong to another company", async () => {
  await asOwner(async (db) => {
    for (const orgId of ["org_crowd", "org_small"]) await db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'discounts', 'Discounts')", [orgId]);
    const add = "INSERT INTO policy_passages SELECT $1, 'discounts', r.line, 'Rule ' || r.line, r.embedding::vector, 'test' FROM unnest($2::int[], $3::text[]) AS r (line, embedding)";
    // 200 rules that are almost exactly what we will ask for, and one of ours that is a little further away.
    const lines = Array.from({ length: 200 }, (_, i) => i + 1);
    await db.query(add, ["org_crowd", lines, lines.map((line) => arrow(1, line / 10_000))]);
    await db.query(add, ["org_small", [1], [arrow(1, 1)]]);
  });

  const asked: Asked = { model: "test", embedding: arrow(1, 0), threshold: 0.5, codes: [] };
  const search = (setting?: string) =>
    asConnector((db) =>
      inTenantTransaction(db, "org_small", async (each: Client) => {
        // With so few rows Postgres would not use the index, so for this test we take its other ways away.
        for (const other of ["enable_seqscan", "enable_bitmapscan", "enable_sort"]) await each.query(`SET LOCAL ${other} = off`);
        if (setting) await each.query(`SET LOCAL hnsw.iterative_scan = ${setting}`);
        const { rows } = await each.query("EXPLAIN SELECT line FROM policy_passages WHERE org_id = $1 AND embedding_model = 'test' ORDER BY embedding <=> $2::vector LIMIT 3", ["org_small", asked.embedding]);
        expect(JSON.stringify(rows)).toContain("policy_passages_by_meaning"); // proof that the index is really used
        return (await searchPolicies(each, "org_small", asked)).passages.map((passage) => passage.text);
      }),
    );

  expect(await search()).toEqual(["Rule 1"]); // what the server gets, with the setting from migration 011
  expect(await search("off")).toEqual([]); // without it, our only rule is lost
});
