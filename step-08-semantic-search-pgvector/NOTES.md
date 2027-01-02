# Step 08 notes: Search by Meaning with pgvector on Neon

Live server: https://learn-mcp-step-08.m-hoodkhatri7.workers.dev/mcp
Route: On my own (also learning in FDE-102 with Sir Junaid Shaukat)
Hours: total ___
Defence video: ___

## What I built and how to run it

My server can now search by meaning, not only by words. Each company's sales policies are cut into single rules. An AI model (`bge-m3` on Workers AI) turns each rule into an embedding, a list of 1,024 numbers that stands for its meaning. The embeddings are stored in Neon with pgvector, beside the company's other data and behind the same row-level security.

There are three new tools, so the server now has 15:

- `search_sales_policy` finds the rules that answer a question, with the document and the line. If no rule is close enough, it says so and doesn't guess.
- `find_products` finds products by what they are for. An exact size or code in the question is checked first.
- `add_policy_document` lets an admin save a new version of a policy.

To run it, from inside the step folder:

```powershell
npm install
npm run migrate:all
npm run embed -- <company id> small-distributor
npm run dev
npm test
npm run eval:retrieval
```

## My decisions

- **Two sample companies with different rules.** The small distributor allows 15% off and the large retailer 10%, so one question shows whether the companies stay apart. I approved this in the plan.
- **One rule is one passage.** Claude proposed this. Each answer can then point to one exact line.
- **The company comes only from the verified token.** This is the bootcamp's rule. No search tool takes a company ID.
- **The threshold is 0.52.** A rule below it is not shown. It sits between the lowest right answer (0.564) and the highest wrong one (0.481) in the question set.
- **Words and meaning together, only for products.** People ask for products by size, such as "950g", and meaning alone can miss that.
- **An index that keeps looking** (`hnsw.iterative_scan = strict_order`). Without it, a small company beside a large one got no results. See the next section.
- **A rule for testing.** I asked Claude to run only the related tests after each piece, and the full suite once before the deploy.

## Retrieval results

`evals/retrieval.json` has 12 questions: 10 that the policies answer and 2 that they don't.

| Embedder | Right rule in the top three | Correct abstentions | Threshold |
| --- | --- | --- | --- |
| `bge-m3`, the real model | 10 of 10 | 2 of 2 | 0.52 |
| The small test embedder, in CI | 9 of 10 | 1 of 2 | 0.3 |

CI runs the questions on every push to this step. It uses the test embedder, so it needs no secrets, and it fails if the scores drop below these.

**Words against meaning** (the place of the right product in the results)

| Question | Meaning only | Words only | Both |
| --- | --- | --- | --- |
| the 950g pack | not found | 1st | 1st |
| Do we sell a 1.5L bottle? | not found | 2nd | 1st |
| a 150g bag | 1st | 1st | 1st |

## Speed and cost

| Situation | What Postgres does | Time |
| --- | --- | --- |
| Today, 12 rules | Reads them all (`Seq Scan`) | 5.7 ms |
| 4,000 rules, no index | Reads them all | 12 ms |
| 4,000 rules, with the HNSW index | Jumps to the nearest (`Index Scan`) | 1.2 ms |

- The index isn't used at today's size. It starts to matter with thousands of rules.
- With the index, a company with 12 rules beside one with 4,000 first got 0 results, because the 40 nearest rules belonged to the other company. Migration 011 fixes this, and `test/vector-index.test.ts` proves it.
- **Storage for each 1,000 rules:** about 14 MB (6 MB for the rules and 8 MB for the index), measured. On Neon's paid plan that is about $0.005 a month.
- **Workers AI for each 1,000 rules:** about 30 neurons, an estimate from the length of the sample rules. 10,000 a day are free.

## Test results

- **Full suite, 1 January 2027:** 211 tests. Two failed and one stopped when the connection dropped. After two small fixes, those three passed when run again, so every test has passed, but not in one single run.
- **Two companies on my laptop, with the real model (1 January 2027):** Claude ran this with a script and made-up people. All 9 checks passed. The same discount question gave 15% for one company and 10% for the other. Both found no rule about staff holidays. When one company sent the other's ID, it still got only its own rules.
- **Found while testing:** "good for a hot day" put potato chips first. "a cold drink for a hot day" put mango juice first. A clearer question gives a better result.

**Live server**

- Without signing in, a call to `/mcp` got 401.
- **ChatGPT as Rashid, the large retailer with its own database (2 January 2027, run by Claude in my browser):** all four answers were right.
  - Discount without asking: 10%, with `Discounts`, line 3.
  - Staff holidays: it said the policies don't cover this.
  - Opened juice: not accepted, except for a safety recall, with `Returns`, line 4.
  - A cold drink for a hot day: Mango Juice 1L.
- **Claude as my own company, in the shared database (2 January 2027, run by Claude in my browser):** the same four questions, and all four answers were right.
  - Discount without asking: 15%, with `discounts`, line 3.
  - Staff holidays: it said the policies don't cover this.
  - Opened juice: not accepted, unless it arrived spoiled, with `returns`, line 4.
  - A cold drink for a hot day: Mango Juice 1L, and Mineral Water 1.5L as a second choice.
- **The same question, two companies:** 15% for mine and 10% for Rashid's, so each company got its own rule.
- **Pictures:** `chatgpt.png` shows the cited discount answer and the abstention. `claude.png` shows the cited answer in Claude, and `claude-abstains.png` the abstention.

## Practice

Practice:

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
