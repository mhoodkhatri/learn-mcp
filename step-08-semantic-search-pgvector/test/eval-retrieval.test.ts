import { expect, it } from "vitest";
import questionFile from "../evals/retrieval.json";
import { readPolicy } from "../scripts/embed-policies.ts";
import { type Answer, judge, questionSetSchema } from "../scripts/eval-retrieval.ts";

const set = questionSetSchema.parse(questionFile);
const answer = (expected: string, correct: boolean): Answer => ({ company: "a", question: "q", expected, correct, place: null, similarity: null });

it("has six questions for each company, one of them off-topic, and every expected rule really exists", () => {
  const files = import.meta.glob<string>("../policies/*/*.md", { query: "?raw", import: "default", eager: true });
  for (const company of ["small-distributor", "large-retailer"]) {
    const questions = set.questions.filter((each) => each.company === company);
    expect(questions).toHaveLength(6);
    expect(questions.filter((each) => each.expect === "abstain")).toHaveLength(1);
    for (const { expect: right } of questions) {
      if (right === "abstain") continue;
      const { rules } = readPolicy(`${right.document}.md`, files[`../policies/${company}/${right.document}.md`]);
      expect(rules.find((rule) => rule.line === right.line)?.content).toContain(right.says);
    }
  }
});

it("fails when either score drops, and when the model has no scores to compare with", () => {
  const answers = [answer("returns, line 3", true), answer("returns, line 4", false), answer("abstain", true)];
  expect(judge(answers, { found: 1, abstained: 1 })).toEqual({ found: 1, abstained: 1, problems: [] });
  expect(judge(answers, { found: 2, abstained: 1 }).problems).toEqual(["found in the top three dropped to 1, and it must reach 2"]);
  expect(judge(answers, { found: 1, abstained: 2 }).problems).toEqual(["correct abstentions dropped to 1, and they must reach 2"]);
  expect(judge(answers, undefined).problems).toEqual(["must_reach has no scores for this model"]);
});
