import { beforeAll, expect, it } from "vitest";
import { callToolAs, rpcAs } from "../auth-helpers.ts";
import { type Company, everythingOf, threeCompanies } from "./companies.ts";

// Ayesha: shared database. Rashid: a database of his own. Xenia: a third company, with rows in both.
let ayesha: Company;
let rashid: Company;
let xenia: Company;
beforeAll(async () => {
  ({ ayesha, rashid, xenia } = await threeCompanies());
}, 180_000);

type Call = [args: Record<string, unknown>, mustContain: string];

/**
 * How to attack through each tool: first a normal call, then calls that name something of the victim's.
 * mustContain is the attacker's OWN data, or the refusal, so a tool that answers nothing can't pass.
 * A new tool must be added here, or the first test fails.
 */
const ATTACKS: Record<string, { normal: (me: Company) => Call; naming?: (me: Company, victim: Company) => Call[] }> = {
  answer_business_question: { normal: (me) => [{ question: "biggest_orders" }, `${me.name} Hidden Shop`] },
  compare_designs: { normal: (me) => [{ question: "revenue_by_product" }, `"flat_total":${me.price},"normalized_total":${me.price}`] },
  describe_schema: { normal: () => [{}, '"your_rows":1'] },
  get_company_settings: { normal: (me) => [{}, `"sales_threshold":${me.price}`] },
  get_sales_summary: { normal: (me) => [{ group_by: "product" }, `"total":{"orders":1,"units_sold":1,"revenue":${me.price}}`] },
  list_company_members: { normal: (me) => [{}, me.email] },
  list_my_companies: { normal: (me) => [{}, `${me.name}'s company`] },
  list_orders: {
    normal: (me) => [{}, `"matching":{"orders":1,"revenue":${me.price}}`],
    naming: (_me, victim) => [
      [{ customer: `${victim.name} Hidden` }, '"matching":{"orders":0,'],
      [{ product: `${victim.name} Hidden` }, '"matching":{"orders":0,'],
    ],
  },
  search_sales_policy: {
    normal: (me) => [{ question: "hidden rule" }, `${me.name} Hidden Rule`],
    // Asks in the victim's own words. The nearest rule in the whole table is theirs, but only mine may come back.
    naming: (me, victim) => [[{ question: `${victim.name} Hidden Rule` }, `${me.name} Hidden Rule`]],
  },
  find_products: {
    normal: (me) => [{ looking_for: "hidden grain" }, `${me.name} Hidden Grain`],
    naming: (me, victim) => [[{ looking_for: `${victim.name} Hidden Grain` }, `${me.name} Hidden Grain`]],
  },
  // The five tools that change something.
  // Every company has a document named "discounts". Saving mine must leave theirs as it was.
  add_policy_document: { normal: () => [{ document: "discounts", title: "Discounts", text: "1. At most 5% off" }, '"rules_saved":1,"rules_replaced":1'] },
  create_order: {
    normal: (me) => [{ customer: `${me.name} Hidden Shop`, items: [{ product: `${me.name} Hidden Rice`, quantity: 2 }] }, `${me.name} Hidden Shop`],
    naming: (me, victim) => [
      [{ customer: `${victim.name} Hidden`, items: [{ product: `${me.name} Hidden Rice`, quantity: 1 }] }, "The order was not saved"],
      [{ customer: `${me.name} Hidden Shop`, items: [{ product: `${victim.name} Hidden`, quantity: 1 }] }, "The order was not saved"],
    ],
  },
  update_company_settings: { normal: () => [{ currency: "GBP" }, '"currency":"GBP"'] },
  invite_member: { normal: () => [{ email: "new-person@example.test" }, '"email":"new-person@example.test"'] },
  remove_member: {
    normal: () => [{ email: "nobody@example.test" }, "Nobody was removed"],
    naming: (_me, victim) => [[{ email: victim.email }, "Nobody was removed"]],
  },
};
const CHANGING = ["add_policy_document", "create_order", "update_company_settings", "invite_member", "remove_member"];

it("has an attack for every tool, and has no resources or prompts that nobody attacks", async () => {
  const { result } = await rpcAs(ayesha, "tools/list");
  expect((result!.tools as { name: string }[]).map((tool) => tool.name).sort()).toEqual(Object.keys(ATTACKS).sort());
  // -32601 means "this server doesn't have that". If someone adds one, this fails until it has a test of its own.
  for (const method of ["resources/list", "resources/templates/list", "prompts/list"]) {
    expect((await rpcAs(ayesha, method)).error?.code, method).toBe(-32601);
  }
});

it("has something to steal: the third company can see its own secrets", async () => {
  const { text } = await callToolAs(xenia, "list_orders");
  expect(text).toContain("Xenia Hidden Shop");
  expect(text).toContain(String(xenia.price));
});

it.each(["shared company against the others", "dedicated company against the others"])("%s: no tool shows or changes anything of theirs", async (direction) => {
  const me = direction.startsWith("shared") ? ayesha : rashid;
  const victims = [ayesha, rashid, xenia].filter((company) => company !== me);
  const secrets = victims.flatMap((victim) => victim.secrets);
  const before = await Promise.all(victims.map(everythingOf));

  const attack = async (tool: string, [args, mustContain]: Call) => {
    const { text } = await callToolAs(me, tool, args);
    expect(text, tool).toContain(mustContain);
    expect(secrets.filter((secret) => text.includes(secret)), `${tool} ${JSON.stringify(args)}`).toEqual([]);
  };
  const callsTo = (tool: string): [string, Call][] =>
    [ATTACKS[tool].normal(me), ...victims.flatMap((victim) => ATTACKS[tool].naming?.(me, victim) ?? [])].map((call) => [tool, call]);

  // Reading first, three at a time, because many connections at once can fail on a slow network. Then the changes, one by one.
  const reading = Object.keys(ATTACKS).filter((tool) => !CHANGING.includes(tool)).flatMap(callsTo);
  for (let i = 0; i < reading.length; i += 3) await Promise.all(reading.slice(i, i + 3).map(([tool, call]) => attack(tool, call)));
  for (const [tool, call] of CHANGING.flatMap(callsTo)) await attack(tool, call);

  expect(await Promise.all(victims.map(everythingOf))).toEqual(before);
}, 240_000);
