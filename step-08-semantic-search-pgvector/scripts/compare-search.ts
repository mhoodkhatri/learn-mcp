// Compares search by words with search by meaning, for questions that name an exact pack size or code.
// Run it with `npm run compare:search`. It only reads the sample products, and changes nothing.
import { findProducts, understand } from "../src/search.ts";
import { embedderFromEnv } from "./embed-policies.ts";
import { withDatabase } from "./migrate-all.ts";

const ORG = "org_demo";
// Our catalog has no product codes, so these use the nearest thing to one: a pack size that only one product has.
const QUESTIONS = [
  { question: "the 950g pack", right: "Black Tea 950g" },
  { question: "Do we sell a 1.5L bottle?", right: "Mineral Water 1.5L" },
  { question: "a 150g bag", right: "Potato Chips 150g" },
];

const embedder = embedderFromEnv();
const asked = await Promise.all(QUESTIONS.map(({ question }) => understand(embedder, question)));
const rows = await withDatabase(process.env.DATABASE_URL!, async (db) => {
  const results = [];
  const placeOf = (right: string, names: string[]) => (names.includes(right) ? names.indexOf(right) + 1 : "not found");
  for (const [i, { question, right }] of QUESTIONS.entries()) {
    const meaning = await findProducts(db, ORG, { ...asked[i], codes: [] }); // without the sizes and codes
    const both = await findProducts(db, ORG, asked[i]); // what a user gets
    // Postgres's own search by words. 'simple' keeps every word as it is, which suits codes and sizes.
    const words = await db.query<{ name: string }>(
      `SELECT name FROM products, to_tsquery('simple', $2) AS q
       WHERE org_id = $1 AND to_tsvector('simple', name || ' ' || description) @@ q
       ORDER BY ts_rank(to_tsvector('simple', name || ' ' || description), q) DESC, name LIMIT 5`,
      [ORG, question.toLowerCase().match(/[a-z\d.]+/g)!.join(" | ")], // any of the words may match
    );
    results.push({
      question,
      right,
      "by meaning": placeOf(right, meaning.products.map((each) => each.product)),
      "by words": placeOf(right, words.rows.map((each) => each.name)),
      "both, as in find_products": placeOf(right, both.products.map((each) => each.product)),
    });
  }
  return results;
});
console.table(rows);
