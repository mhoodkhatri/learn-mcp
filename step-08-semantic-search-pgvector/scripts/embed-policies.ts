// Loads a folder of sample policies for one company, and makes the embeddings of its rules and its products.
// Run it with `npm run embed -- <company id> <folder in policies/>` (dev) or `npm run embed:step -- ...` (live).
// This is a developer's script, run by hand. No MCP tool can reach it or choose a company.
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Client } from "pg";
import { SHARED_BINDING } from "../src/databases.ts";
import { realEmbedder, REAL_MODEL, testEmbedder, type Embedder } from "../src/embeddings.ts";
import { embedRules, replaceDocument, splitIntoRules, toVector, type PolicyDocument } from "../src/policies.ts";
import { urlNameFor, withDatabase } from "./migrate-all.ts";

/** The same model as the server's, but over the internet, because a script has no AI binding. */
export const cloudflareEmbedder = (accountId: string, token: string, send: typeof fetch = fetch): Embedder =>
  realEmbedder(async (texts) => {
    const response = await send(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${REAL_MODEL}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: texts }),
    });
    // Only the status goes in the message, never the request, because it holds the token.
    if (!response.ok) throw new Error(`Workers AI answered ${response.status}. For 401 or 403, check the token and the account ID.`);
    return ((await response.json()) as { result?: { data?: unknown } }).result?.data;
  });

/** Turns a policy file into a document. The file's name becomes the short name, and its first heading the title. */
export function readPolicy(fileName: string, text: string): PolicyDocument {
  const title = /^#\s+(.+)$/m.exec(text)?.[1].trim();
  const rules = splitIntoRules(text);
  if (!title || rules.length === 0) throw new Error(`${fileName} needs a "# Title" and at least one rule.`);
  return { documentId: basename(fileName, ".md"), title, rules };
}

/** Reads every document in one folder of policies/. */
export async function readPolicies(folder: string): Promise<PolicyDocument[]> {
  const path = join(import.meta.dirname, "..", "policies", basename(folder));
  const files = (await readdir(path)).filter((file) => file.endsWith(".md")).sort();
  return Promise.all(files.map(async (file) => readPolicy(file, await readFile(join(path, file), "utf8"))));
}

/** The embedder that the environment asks for: the test one, or the real model with the token from .dev.vars.workers-ai. */
export function embedderFromEnv({ EMBEDDER, WORKERS_AI_ACCOUNT_ID, WORKERS_AI_API_TOKEN } = process.env): Embedder {
  if (EMBEDDER === "test") return testEmbedder;
  if (!WORKERS_AI_ACCOUNT_ID || !WORKERS_AI_API_TOKEN || WORKERS_AI_API_TOKEN === "PASTE-HERE") throw new Error("Paste your Workers AI token into .dev.vars.workers-ai first.");
  return cloudflareEmbedder(WORKERS_AI_ACCOUNT_ID, WORKERS_AI_API_TOKEN);
}

/** Saves the documents, and embeds every product description that has no embedding from this model. All of it, or none of it. */
export async function loadCompany(db: Client, orgId: string, documents: PolicyDocument[], embedder: Embedder): Promise<{ rules: number; products: number }> {
  const { rows: products } = await db.query<{ product_id: number; description: string }>(
    "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL AND description_model IS DISTINCT FROM $2 ORDER BY product_id",
    [orgId, embedder.model],
  );
  // First the slow part, the model. The transaction starts after it.
  const ruleEmbeddings: number[][][] = [];
  for (const document of documents) ruleEmbeddings.push(await embedRules(embedder, document));
  const productEmbeddings = await embedder.embed(products.map((product) => product.description));

  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const [i, document] of documents.entries()) await replaceDocument(db, orgId, document, ruleEmbeddings[i], embedder.model);
    await db.query(
      `UPDATE products p SET description_embedding = e.embedding::vector, description_model = $2
       FROM unnest($3::int[], $4::text[], $5::text[]) AS e (product_id, description, embedding)
       WHERE p.org_id = $1 AND p.product_id = e.product_id AND p.description = e.description`,
      [orgId, embedder.model, products.map((product) => product.product_id), products.map((product) => product.description), productEmbeddings.map(toVector)],
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
  return { rules: documents.reduce((sum, { rules }) => sum + rules.length, 0), products: products.length };
}

// Only when this file is run directly, not when the tests import it.
if (import.meta.main) {
  const [orgId, folder] = process.argv.slice(2);
  const { DATABASE_URL } = process.env;
  try {
    if (!orgId || !folder || !DATABASE_URL?.startsWith("postgres")) throw new Error("Usage: npm run embed -- <company id> <folder in policies/>, for example: npm run embed -- org_demo small-distributor");
    const embedder = embedderFromEnv();
    const documents = await readPolicies(folder);

    // The company may have a database of its own. Only the shared database knows, exactly as in the server.
    const { rows } = await withDatabase(DATABASE_URL, (db) => db.query<{ binding: string }>("SELECT binding FROM tenants WHERE org_id = $1", [orgId]));
    const urlName = urlNameFor(rows[0]?.binding ?? SHARED_BINDING);
    const url = process.env[urlName];
    if (!url) throw new Error(`This company's database is ${urlName}, but its connection string is not in the file.`);

    const { rules, products } = await withDatabase(url, (db) => loadCompany(db, orgId, documents, embedder));
    console.log(`${orgId}: saved ${documents.length} documents with ${rules} rules, and embedded ${products} products, with ${embedder.model}.`);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
