import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import { cloudflareEmbedder, readPolicy } from "../scripts/embed-policies.ts";
import { chooseEmbedder, embedder } from "../src/embed.ts";
import { DIMENSIONS, realEmbedder, testEmbedder } from "../src/embeddings.ts";
import { splitIntoRules } from "../src/policies.ts";

/** Cosine similarity: 1 means the same direction, 0 means nothing in common. pgvector's <=> is 1 minus this. */
function similarity(a: number[], b: number[]) {
  const dot = (x: number[], y: number[]) => x.reduce((sum, number, i) => sum + number * y[i], 0);
  return dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));
}
const list = (length: number) => Array<number>(length).fill(0.5);

// ---------- Embeddings ----------

it("uses the test embedder in tests, and refuses a name it doesn't know", () => {
  expect(env.EMBEDDER).toBe("test");
  expect(embedder()).toBe(testEmbedder);
  expect(() => chooseEmbedder("tset")).toThrow('no embedder named "tset"');
});

it("puts texts with a similar meaning closer together, and gives the same list every time", async () => {
  const [question, rule, other, again] = await testEmbedder.embed(["Can I make it cheaper for a buyer?", "Discount for a customer", "Opened food was spoiled", "Can I make it cheaper for a buyer?"]);
  expect(question).toHaveLength(DIMENSIONS);
  expect(again).toEqual(question);
  expect(similarity(question, rule)).toBeGreaterThan(0.7);
  expect(similarity(question, other)).toBeLessThan(0.1);
});

it.each([
  ["a list with 768 numbers", [list(768)], "Expected 1024 numbers in each embedding, but one has 768"],
  ["a list that holds text", [[...list(1023), "x"]], "holds something that isn't a number"],
  ["too few lists", [], "Expected 1 embeddings from the model, but got 0"],
  ["no lists at all", undefined, "but got none"],
])("fails loudly when the model answers with %s", async (_what, answer, message) => {
  await expect(realEmbedder(async () => answer).embed(["one text"])).rejects.toThrow(message);
});

it("sends a long document in batches of 50 and keeps the order", async () => {
  const sizes: number[] = [];
  const model = realEmbedder(async (texts) => {
    sizes.push(texts.length);
    return texts.map((text) => [Number(text), ...list(1023)]);
  });
  const embeddings = await model.embed(Array.from({ length: 120 }, (_, i) => String(i)));
  expect(sizes).toEqual([50, 50, 20]);
  expect(embeddings.map((embedding) => embedding[0])).toEqual(Array.from({ length: 120 }, (_, i) => i));
});

it("asks Workers AI for the right model, and never puts the token in an error", async () => {
  const send = vi.fn<typeof fetch>(async () => Response.json({ result: { data: [list(DIMENSIONS)] } }));
  await cloudflareEmbedder("my-account", "secret-token", send).embed(["a rule"]);
  expect(send.mock.calls[0][0]).toBe("https://api.cloudflare.com/client/v4/accounts/my-account/ai/run/@cf/baai/bge-m3");

  send.mockResolvedValueOnce(new Response("no", { status: 401 }));
  const error = await cloudflareEmbedder("my-account", "secret-token", send).embed(["a rule"]).catch((reason: Error) => reason.message);
  expect(error).toContain("401");
  expect(error).not.toContain("secret-token");
});

// ---------- One passage per rule ----------

it("makes one passage per rule, each with the line it starts on", () => {
  const text = "# Returns\r\n\r\n1. First rule\r\n   goes on here.\r\n2) Second rule\r\n\r\n## More\r\n- Third rule\r\n\r\nA rule without a number";
  expect(splitIntoRules(text)).toEqual([
    { line: 3, content: "First rule goes on here." },
    { line: 5, content: "Second rule" },
    { line: 8, content: "Third rule" },
    { line: 10, content: "A rule without a number" },
  ]);
  expect(splitIntoRules("# Only a title\n\n")).toEqual([]);
});

it("reads all six sample policies, with a lower discount limit for the large retailer", () => {
  const files = import.meta.glob<string>("../policies/*/*.md", { query: "?raw", import: "default", eager: true });
  const rules = Object.fromEntries(Object.entries(files).map(([path, text]) => [path.replace("../policies/", ""), readPolicy(path, text).rules]));
  expect(Object.keys(rules)).toHaveLength(6);
  for (const each of Object.values(rules)) expect(each.map((rule) => rule.line)).toEqual([3, 4, 5, 6]);
  expect(rules["small-distributor/discounts.md"][0].content).toContain("up to 15%");
  expect(rules["large-retailer/discounts.md"][0].content).toContain("up to 10%");
});
