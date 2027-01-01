import { z } from "zod";
import { forTenant } from "./db.ts";
import type { Embedder } from "./embeddings.ts";
import { embedRules, replaceDocument, splitIntoRules } from "./policies.ts";
import type { TenantContext } from "./tenant.ts";

// Limits for one document. They keep a call fast and cheap, because every rule costs one embedding.
const MOST_CHARACTERS = 20_000;
const MOST_RULES = 100;
// The model reads only the start of a very long text, so the end of a very long rule would never be found.
const LONGEST_RULE = 2_000;

// strictObject refuses any field that isn't listed, such as a company ID.
export const addPolicyInput = z.strictObject({
  document: z
    .string()
    .max(60)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use small letters, numbers and single dashes, for example 'credit-terms'")
    .describe("A short name for the document, for example 'returns' or 'credit-terms'. The same name as before replaces that document."),
  title: z.string().trim().min(1).max(100).describe("The document's title, for example 'Credit terms'"),
  text: z
    .string()
    .describe(`The whole document, word for word, with each rule on its own line, for example '1. Goods may be returned within 10 days.' At most ${MOST_CHARACTERS} characters and ${MOST_RULES} rules.`),
});

export const addPolicyOutput = z.object({
  document: z.string(),
  title: z.string(),
  rules_saved: z.number(),
  rules_replaced: z.number().describe("How many rules of the old version were removed. 0 means the document is new."),
  rules: z.array(z.object({ line: z.number(), text: z.string() })).describe("The first rules as they were saved, so the user can check them"),
});

/** Something in the document that the user can fix. Its message is safe to show; other errors are not. */
export class PolicyProblem extends Error {}

/** Saves a document for the company in `tenant`. The caller has already checked that the user is an admin. */
export async function addPolicy(tenant: TenantContext, embedder: Embedder, { document, title, text }: z.infer<typeof addPolicyInput>): Promise<z.infer<typeof addPolicyOutput>> {
  if (text.length > MOST_CHARACTERS) throw new PolicyProblem(`The document has ${text.length} characters, and the most is ${MOST_CHARACTERS}. Split it into smaller documents, one for each subject.`);
  const rules = splitIntoRules(text);
  if (rules.length === 0) throw new PolicyProblem("The document has no rules. Put each rule on its own line.");
  if (rules.length > MOST_RULES) throw new PolicyProblem(`The document has ${rules.length} rules, and the most is ${MOST_RULES}. Split it into smaller documents, one for each subject.`);
  const long = rules.find((rule) => rule.content.length > LONGEST_RULE);
  if (long) throw new PolicyProblem(`The rule on line ${long.line} has ${long.content.length} characters, and the most is ${LONGEST_RULE}. Split it into shorter rules, each on its own line.`);

  const policy = { documentId: document, title, rules };
  // First the slow part, the model. The transaction starts after it.
  const embeddings = await embedRules(embedder, policy).catch((cause: unknown) => {
    throw new EmbeddingFailed((cause as Error).message);
  });
  const rules_replaced = await forTenant(tenant, (db) => replaceDocument(db, tenant.orgId, policy, embeddings, embedder.model), "READ WRITE");
  return { document, title, rules_saved: rules.length, rules_replaced, rules: rules.slice(0, 5).map(({ line, content }) => ({ line, text: content })) };
}

/** The model failed, so we never reached the database, and we know that nothing was saved. */
export class EmbeddingFailed extends Error {}
