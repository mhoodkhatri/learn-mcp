import { env, exports } from "cloudflare:workers";
import { DatabaseError } from "pg";
import { beforeAll, expect, expectTypeOf, it, vi } from "vitest";
import { logProblem } from "../src/db.ts";
import { resolveTenant, tenantKey, tenantObjectName, type TenantEnvelope } from "../src/tenant.ts";
import { callToolAs, signUpAndConnect, type TestUser } from "./auth-helpers.ts";
import { tenantFor } from "./tenant-for.ts";
import { twoCompanies } from "./two-companies.ts";

// Ayesha's company has the sample sales. Bilal's has one sale of its own.
let ayesha: TestUser;
let bilal: TestUser;
beforeAll(async () => {
  ({ ayesha, bilal } = await twoCompanies());
}, 120_000);

// ---------- Who gets a tenant context ----------

it("takes the company and user from the token, and the role from the database", async () => {
  const result = await resolveTenant({ sub: bilal.userId, org_id: bilal.orgId, azp: "app" });
  expect(result).toEqual({
    ok: true,
    clientId: "app",
    tenant: { orgId: bilal.orgId, userId: bilal.userId, role: "admin", tier: "shared", binding: "HYPERDRIVE", requestId: expect.any(String) },
  });
});

it("gives no context for a company the user isn't in, or when the token names no company", async () => {
  expect(await resolveTenant({ sub: bilal.userId, org_id: ayesha.orgId, azp: "app" })).toMatchObject({ ok: false });
  expect(await resolveTenant({ sub: bilal.userId, azp: "app" })).toMatchObject({ ok: false });
});

it("refuses a removed member's token on the next tool call, even though it hasn't expired", async () => {
  const sana = await signUpAndConnect("Sana");
  expect((await callToolAs(sana, "list_company_members")).isError).toBe(false);
  await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(sana.userId, sana.orgId).run();
  await expect(callToolAs(sana, "list_company_members")).rejects.toThrow("answered 403");
  await expect(callToolAs(sana, "list_orders")).rejects.toThrow("answered 403");
});

it("refuses the admin tool to a demoted admin on the next call, but keeps them in their company", async () => {
  const omar = await signUpAndConnect("Omar");
  expect((await callToolAs(omar, "list_company_members")).isError).toBe(false);
  await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(omar.userId, omar.orgId).run();
  const refused = await callToolAs(omar, "list_company_members");
  expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("Forbidden (403)") });
  expect(refused.data).toBeUndefined();
  expect((await callToolAs(omar, "list_orders")).isError).toBe(false);
});

// ---------- No tool input can choose the company ----------

/** Every field name in a tool's input schema, also the ones inside lists and objects. */
function fieldNames(schema: unknown): string[] {
  if (typeof schema !== "object" || schema === null) return [];
  const own = "properties" in schema ? Object.keys(schema.properties as object) : [];
  return [...own, ...Object.values(schema).flatMap(fieldNames)];
}

it("has no tool that asks for a company or a user", async () => {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${bilal.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const line = (await response.text()).split("\n").find((l) => l.startsWith("data: ")) ?? "";
  const { tools } = JSON.parse(line.slice("data: ".length)).result as { tools: { name: string; inputSchema: unknown }[] };
  expect(tools).toHaveLength(15);
  const fields = tools.flatMap((tool) => fieldNames(tool.inputSchema).map((field) => `${tool.name}.${field}`));
  expect(fields).toContain("create_order.quantity"); // proof that we really look inside lists
  expect(fields.filter((field) => /\.(org|organi[sz]ation|company|tenant|user|member)(_?(id|name|slug))?$/i.test(field))).toEqual([]);
});

it("gives the same answer when an input names another company", async () => {
  const sneaky = { org_id: ayesha.orgId, orgId: ayesha.orgId, company: ayesha.orgId, tenant: ayesha.orgId, user_id: ayesha.userId };
  const calls: [tool: string, args: Record<string, unknown>][] = [
    ["answer_business_question", { question: "biggest_orders" }],
    ["get_sales_summary", { group_by: "customer" }],
    ["list_orders", {}],
    ["describe_schema", {}],
    ["compare_designs", {}],
    ["list_company_members", {}],
    ["list_my_companies", {}],
    ["get_company_settings", {}],
    ["search_sales_policy", { question: "How much discount can I give?" }],
    ["find_products", { looking_for: "a bag" }],
  ];
  const compare = async ([tool, args]: (typeof calls)[number]) => {
    const [honest, tricked] = await Promise.all([callToolAs(bilal, tool, args), callToolAs(bilal, tool, { ...args, ...sneaky })]);
    expect(honest.isError).toBe(false);
    expect(tricked).toEqual(honest);
  };
  // Three tools at a time: opening every connection at once can fail on a slow network.
  await Promise.all(calls.slice(0, 3).map(compare));
  await Promise.all(calls.slice(3, 6).map(compare));
  await Promise.all(calls.slice(6, 9).map(compare));
  await Promise.all(calls.slice(9).map(compare));
  // The tool that writes is stricter: it refuses the whole call.
  const order = { customer: "Bilal Only Shop", items: [{ product: "Jute Bag", quantity: 1 }] };
  expect((await callToolAs(bilal, "create_order", { ...order, ...sneaky })).isError).toBe(true);
});

// ---------- The helpers ----------

it("starts every key with the company", () => {
  expect(tenantKey({ orgId: "a" }, "settings")).toBe("org:a:settings");
  expect(tenantKey({ orgId: "a" }, "report", "2026-12")).toBe("org:a:report:2026-12");
  expect(tenantKey({ orgId: "b" }, "settings")).not.toBe(tenantKey({ orgId: "a" }, "settings"));
});

it("refuses key parts that could make two keys look the same", () => {
  expect(() => tenantKey({ orgId: "a" }, "report:2026")).toThrow("colon");
  expect(() => tenantKey({ orgId: "a" }, "")).toThrow("empty");
});

it("gives one person a different object in each company", () => {
  expect(tenantObjectName({ orgId: "a", userId: "u1" })).toBe("org:a:user:u1");
  expect(tenantObjectName({ orgId: "b", userId: "u1" })).toBe("org:b:user:u1");
});

it("defines what background work carries: company, user and request, nothing else", () => {
  // Checked by `npm run typecheck`, because a type is gone by the time the code runs.
  expectTypeOf<TenantEnvelope>().toEqualTypeOf<{ readonly orgId: string; readonly userId: string; readonly requestId: string }>();
});

it("logs which company, user and request had a problem, and nothing from the row", () => {
  const written = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const error = Object.assign(new DatabaseError("Key (email)=(secret@shop.example) already exists", 1, "error"), { code: "23505" });
    logProblem(tenantFor("org_a", "user_a"), "Sales query failed", error);
    expect(written).toHaveBeenCalledOnce();
    expect(JSON.parse(written.mock.calls[0][0] as string)).toEqual({
      problem: "Sales query failed", reason: "Postgres error 23505", orgId: "org_a", userId: "user_a", requestId: "test-request",
    });
  } finally {
    written.mockRestore();
  }
});
