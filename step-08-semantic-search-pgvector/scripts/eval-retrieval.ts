// Asks the questions in evals/retrieval.json and counts how often the search is right. It fails if a score drops.
// `npm run eval:retrieval` uses the real model. CI uses the test embedder, which needs no internet and no token.
// It changes nothing: the two companies are made inside one transaction, which is undone at the end.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";
import { z } from "zod";
import type { Embedder } from "../src/embeddings.ts";
import { embedRules, replaceDocument } from "../src/policies.ts";
import { searchPolicies, understand } from "../src/search.ts";
import { embedderFromEnv, readPolicies } from "./embed-policies.ts";
import { withDatabase } from "./migrate-all.ts";

const score = z.object({ found: z.number().int(), abstained: z.number().int() });
export const questionSetSchema = z.object({
  /** The lowest scores we accept, for each model. Raise them when the search gets better. Never lower them to make a failure go away. */
  must_reach: z.record(z.string(), score),
  questions: z.array(
    z.object({
      company: z.string(),
      question: z.string(),
      // `says` is part of the rule's text. It proves that we got this company's rule, and not the other one's on the same line.
      expect: z.union([z.literal("abstain"), z.object({ document: z.string(), line: z.number().int(), says: z.string() })]),
    }),
  ),
});
export type QuestionSet = z.infer<typeof questionSetSchema>;

export interface Answer {
  company: string;
  question: string;
  expected: string;
  correct: boolean;
  /** Where the right rule came, from 1 to 3, or null when it was not in the top three. */
  place: number | null;
  /** How similar the right rule was, or for an off-topic question, how similar the nearest wrong rule was. */
  similarity: number | null;
}

/** Saves each company's policies, asks every question, and then undoes everything. */
export async function askAll(db: Client, { questions }: QuestionSet, embedder: Embedder): Promise<Answer[]> {
  // First the slow part, the model.
  const companies = [...new Set(questions.map((each) => each.company))];
  const documents = await Promise.all(
    companies.map(async (company) => Promise.all((await readPolicies(company)).map(async (document) => ({ company, document, embeddings: await embedRules(embedder, document) })))),
  );
  const asked = await Promise.all(questions.map((each) => understand(embedder, each.question)));

  await db.query("BEGIN");
  try {
    // A name that no real company can have, because real IDs have no colon.
    const idOf = (company: string) => `eval:${company}`;
    for (const { company, document, embeddings } of documents.flat()) {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [idOf(company)]);
      await replaceDocument(db, idOf(company), document, embeddings, embedder.model);
    }

    const answers: Answer[] = [];
    for (const [i, { company, question, expect }] of questions.entries()) {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [idOf(company)]);
      const real = await searchPolicies(db, idOf(company), asked[i]); // what a user would get
      const all = await searchPolicies(db, idOf(company), { ...asked[i], threshold: -1 }); // the same three rules, whatever their score
      if (expect === "abstain") {
        answers.push({ company, question, expected: "abstain", correct: real.abstained, place: null, similarity: all.passages[0]?.similarity ?? null });
        continue;
      }
      const isRight = (rule: { document: string; line: number; text: string }) => rule.document === expect.document && rule.line === expect.line && rule.text.includes(expect.says);
      const place = all.passages.findIndex(isRight);
      answers.push({
        company,
        question,
        expected: `${expect.document}, line ${expect.line}`,
        correct: real.passages.some(isRight),
        place: place < 0 ? null : place + 1,
        similarity: place < 0 ? null : all.passages[place].similarity,
      });
    }
    return answers;
  } finally {
    await db.query("ROLLBACK");
  }
}

/** Counts the right answers, and lists what is wrong compared with the lowest scores we accept. */
export function judge(answers: Answer[], mustReach: z.infer<typeof score> | undefined) {
  const right = answers.filter((answer) => answer.correct);
  const abstained = right.filter((answer) => answer.expected === "abstain").length;
  const found = right.length - abstained;
  const problems: string[] = [];
  if (!mustReach) problems.push("must_reach has no scores for this model");
  else {
    if (found < mustReach.found) problems.push(`found in the top three dropped to ${found}, and it must reach ${mustReach.found}`);
    if (abstained < mustReach.abstained) problems.push(`correct abstentions dropped to ${abstained}, and they must reach ${mustReach.abstained}`);
  }
  return { found, abstained, problems };
}

// Only when this file is run directly, not when the tests import it.
if (import.meta.main) {
  try {
    const url = process.env.DATABASE_URL;
    if (!url?.startsWith("postgres")) throw new Error("DATABASE_URL is not set.");
    const embedder = embedderFromEnv();
    const set = questionSetSchema.parse(JSON.parse(await readFile(join(import.meta.dirname, "..", "evals", "retrieval.json"), "utf8")));
    const answers = await withDatabase(url, (db) => askAll(db, set, embedder));
    console.table(answers);

    const offTopic = set.questions.filter((each) => each.expect === "abstain").length;
    const { found, abstained, problems } = judge(answers, set.must_reach[embedder.model]);
    console.log(`Model: ${embedder.model}`);
    console.log(`Found in the top three: ${found} of ${set.questions.length - offTopic}`);
    console.log(`Correct abstentions: ${abstained} of ${offTopic}`);
    for (const problem of problems) console.error(`FAILED: ${problem}.`);
    if (problems.length > 0) process.exitCode = 1;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
