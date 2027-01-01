import { env } from "cloudflare:workers";
import { beforeAll, expect, it, vi } from "vitest";
import { testEmbedder } from "../src/embeddings.ts";
import { callToolAs, signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { asOwner } from "./owner-db.ts";

// Both are admins of their own company.
let hina: TestUser;
let kamran: TestUser;
beforeAll(async () => {
  [hina, kamran] = await Promise.all([signUpAndConnect("Hina"), signUpAndConnect("Kamran")]);
}, 120_000);

const save = (user: TestUser, document: string, text: string, extra = {}) => callToolAs(user, "add_policy_document", { document, title: "Returns", text, ...extra });
const ask = async (user: TestUser, question: string) => (await callToolAs(user, "search_sales_policy", { question })).data;
const savedFor = (user: TestUser) =>
  asOwner((db) => db.query("SELECT document_id, line, content FROM policy_passages WHERE org_id = $1 ORDER BY document_id, line", [user.orgId])).then(({ rows }) => rows);

it("saves an admin's document, finds its rules, and replaces the old version only for that company", async () => {
  await save(kamran, "returns", "1. Kamran takes goods back within 3 days.");
  expect((await save(hina, "returns", "1. Goods may be returned within 10 days.\n2. Opened food can't be returned.")).data).toMatchObject({ rules_saved: 2, rules_replaced: 0 });
  expect((await ask(hina, "When may goods be returned?")).passages[0]).toMatchObject({ document: "returns", line: 1, text: "Goods may be returned within 10 days." });

  expect((await save(hina, "returns", "# Returns\n\n1. Goods may be returned within 20 days.")).data).toMatchObject({
    rules_saved: 1,
    rules_replaced: 2,
    rules: [{ line: 3, text: "Goods may be returned within 20 days." }],
  });
  expect(await savedFor(hina)).toEqual([{ document_id: "returns", line: 3, content: "Goods may be returned within 20 days." }]);
  expect(await savedFor(kamran)).toEqual([{ document_id: "returns", line: 1, content: "Kamran takes goods back within 3 days." }]);
});

it("refuses an ordinary member, and saves nothing", async () => {
  const member = await signUpAndConnect("Member");
  await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?").bind(member.userId).run();
  expect(await save(member, "returns", "1. Everything is free.")).toMatchObject({ isError: true, text: expect.stringContaining("Forbidden (403)") });
  expect(await savedFor(member)).toEqual([]);
});

it.each([
  ["is too long", "a".repeat(20_001), "20001 characters, and the most is 20000"],
  ["has too many rules", Array.from({ length: 101 }, (_, i) => `${i + 1}. Rule`).join("\n"), "101 rules, and the most is 100"],
  ["has a rule that is too long", `1. Short\n2. ${"a".repeat(2_001)}`, "The rule on line 2 has 2001 characters"],
  ["has only a heading", "# Returns\n\n", "has no rules"],
])("refuses a document that %s, and says why", async (_what, text, reason) => {
  expect(await save(hina, "refused", text)).toMatchObject({ isError: true, text: expect.stringContaining(reason) });
});

it("refuses a name with spaces or capitals, and a company ID", async () => {
  expect((await save(hina, "Credit Terms", "1. Pay in 30 days.")).isError).toBe(true);
  expect((await save(hina, "refused", "1. Pay in 30 days.", { org_id: kamran.orgId })).isError).toBe(true);
  expect((await savedFor(hina)).filter((rule) => rule.document_id === "refused")).toEqual([]);
});

it("keeps the old version when the model fails, and when the database refuses the new one", async () => {
  await save(hina, "discounts", "1. At most 5% off.");
  const old = await savedFor(hina);
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  const model = vi.spyOn(testEmbedder, "embed");
  try {
    model.mockRejectedValueOnce(new Error("model is down"));
    expect(await save(hina, "discounts", "1. At most 90% off.")).toMatchObject({ isError: true, text: expect.stringContaining("Nothing was saved") });
    expect(await savedFor(hina)).toEqual(old);

    // Postgres refuses 768 numbers. By then the old rules are already deleted, so only undoing everything brings them back.
    model.mockResolvedValueOnce([Array<number>(768).fill(0.5)]);
    expect(await save(hina, "discounts", "1. At most 90% off.")).toMatchObject({ isError: true, text: expect.stringContaining("never saved in part") });
    expect(await savedFor(hina)).toEqual(old);
    expect(logs.mock.calls.flat().join()).not.toContain("90%");
  } finally {
    model.mockRestore();
    logs.mockRestore();
  }
});
