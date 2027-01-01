import { beforeAll, expect, it, vi } from "vitest";
import { loadCompany, readPolicy } from "../scripts/embed-policies.ts";
import { copySampleData } from "../scripts/seed-company.ts";
import { testEmbedder, type Embedder } from "../src/embeddings.ts";
import { codesIn } from "../src/search.ts";
import { callToolAs, signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { asOwner } from "./owner-db.ts";

const files = import.meta.glob<string>("../policies/*/*.md", { query: "?raw", import: "default", eager: true });
const policiesIn = (folder: string) => Object.entries(files).filter(([path]) => path.includes(`/${folder}/`)).map(([path, text]) => readPolicy(path, text));

// Sara's company has the small distributor's policies and the sample products. Tariq's has the large retailer's policies. Nida's has nothing.
let sara: TestUser;
let tariq: TestUser;
let nida: TestUser;
beforeAll(async () => {
  [sara, tariq, nida] = await Promise.all([signUpAndConnect("Sara"), signUpAndConnect("Tariq"), signUpAndConnect("Nida")]);
  await asOwner(async (db) => {
    await copySampleData(db, sara.orgId);
    await loadCompany(db, sara.orgId, policiesIn("small-distributor"), testEmbedder);
    await loadCompany(db, tariq.orgId, policiesIn("large-retailer"), testEmbedder);
  });
}, 120_000);

const ask = (user: TestUser, question: string) => callToolAs(user, "search_sales_policy", { question });
const find = (user: TestUser, looking_for: string) => callToolAs(user, "find_products", { looking_for });

it("answers the same question from each company's own policies, with the document and line to cite", async () => {
  const question = "How much discount may a salesperson give without asking?";
  const [hers, his] = await Promise.all([ask(sara, question), ask(tariq, question)]);
  expect(hers.data).toMatchObject({ abstained: false, rules_not_searched: 0 });
  expect(hers.data.passages[0]).toMatchObject({ document: "discounts", title: "Discounts", line: 3, text: expect.stringContaining("up to 15%") });
  expect(his.data.passages[0]).toMatchObject({ document: "discounts", line: 3, text: expect.stringContaining("up to 10%") });
  expect(hers.text).not.toContain("10%");
  expect(his.text).not.toContain("15%");
});

it("puts the best match first, returns at most three rules, and leaves out any below the threshold", async () => {
  const { data } = await ask(sara, "discount for a customer");
  const scores: number[] = data.passages.map((passage: { similarity: number }) => passage.similarity);
  expect(scores.length).toBeGreaterThan(1);
  expect(scores.length).toBeLessThanOrEqual(3);
  expect(scores).toEqual(scores.toSorted((a, b) => b - a));
  expect(Math.min(...scores)).toBeGreaterThanOrEqual(0.3);
});

it("abstains when no rule is close to the question, and tells the model to say so", async () => {
  const { data, isError } = await ask(sara, "Who won the cricket match yesterday?");
  expect(isError).toBe(false);
  expect(data).toEqual({ abstained: true, passages: [], rules_not_searched: 0, message: expect.stringContaining("policies don't cover this") });
});

it("says that there are no policies yet, which is not the same as not covered", async () => {
  expect((await ask(nida, "How much discount can I give?")).data).toMatchObject({ abstained: true, passages: [], message: expect.stringContaining("no policy documents yet") });
});

it("never compares a rule that another model embedded, and says that it was skipped", async () => {
  const older: Embedder = { model: "older-model", embed: testEmbedder.embed };
  const document = { documentId: "gifts", title: "Gifts", rules: [{ line: 3, content: "Birthday gifts are allowed" }] };
  const omar = await signUpAndConnect("Omar");
  await asOwner((db) => loadCompany(db, omar.orgId, [document], older));
  const { data } = await ask(omar, "Are birthday gifts allowed?");
  expect(data).toMatchObject({ abstained: true, passages: [], rules_not_searched: 1, message: expect.stringContaining("1 of the company's 1 rules could not be searched") });
  expect(data.message).not.toContain("don't cover");
});

it("finds a product by what it is for, with today's price, and abstains when nothing fits", async () => {
  const [washing, tractor] = await Promise.all([find(sara, "something for washing clothes"), find(sara, "tractor engine")]);
  expect(washing.data).toMatchObject({ currency: "PKR", abstained: false, products_not_searched: 0 });
  expect(washing.data.products[0]).toMatchObject({ product: "Laundry Detergent 2kg", current_price: expect.any(Number) });
  expect(tractor.data).toMatchObject({ abstained: true, products: [] });
});

it("finds a product by its exact size, which search by meaning misses", async () => {
  const { data } = await find(sara, "the 950g pack");
  expect(data).toMatchObject({ abstained: false });
  expect(data.products[0]).toMatchObject({ product: "Black Tea 950g", similarity: null });
  // A product is never listed twice, also when it fits by size and by meaning.
  const names = (await find(sara, "washing powder for clothes, 2kg")).data.products.map((each: { product: string }) => each.product);
  expect(names[0]).toBe("Laundry Detergent 2kg");
  expect(new Set(names).size).toBe(names.length);
});

it("knows a size or code from a plain number", () => {
  expect(codesIn("Do we sell a 1.5L bottle, or DT-2000?")).toEqual(["1.5L", "DT-2000"]);
  expect(codesIn("2 drinks for 500 rupees")).toEqual([]);
});

it("refuses an empty or a very long question", async () => {
  expect((await ask(sara, "   ")).isError).toBe(true);
  expect((await ask(sara, "a".repeat(501))).isError).toBe(true);
});

it("gives a clear error, and no guess, when the model fails", async () => {
  const broken = vi.spyOn(testEmbedder, "embed").mockRejectedValue(new Error("model is down"));
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const { isError, text } = await ask(sara, "How much discount can I give?");
    expect(isError).toBe(true);
    expect(text).toContain("do not guess");
    expect(text).not.toContain("model is down");
    // The log says what went wrong, but never what the user asked.
    expect(logs.mock.calls.flat().join()).toContain("Embedding the question failed");
    expect(logs.mock.calls.flat().join()).not.toContain("How much discount");
  } finally {
    broken.mockRestore();
    logs.mockRestore();
  }
});
