import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import type { Client } from "pg";
import { z } from "zod";
import { auth, MCP_RESOURCE } from "./auth.ts";
import { type Caller, resolveCaller } from "./caller.ts";
import { compareDesigns, compareOutput, comparisonSchema } from "./compare.ts";
import { readFromDb } from "./db.ts";
import { listCompanyMembers, memberSchema } from "./members.ts";
import { consentPage, selectCompanyPage, signInPage } from "./pages.ts";
import { answerOutput, answerQuestion, questionSchema } from "./questions.ts";
import { describeSchema, schemaOutput } from "./schema.ts";

function errorResult(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

/**
 * Runs a sales query and turns its result into a tool reply. The data goes to the model as
 * structured content, and as JSON text for apps that only read text.
 * If the database fails, the model gets an error it can act on, and the details stay in our logs.
 */
async function salesReply<T extends Record<string, unknown>>(work: (db: Client) => Promise<T>) {
  try {
    const data = await readFromDb(work);
    return { content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: data };
  } catch (error) {
    console.error("Sales query failed:", (error as Error).message);
    return errorResult("The sales database could not answer just now. Wait a few seconds and try once more. If it fails again, tell the user the sales data is unavailable; do not guess an answer.");
  }
}

// The handler calls this factory for every request, so no two requests share a server.
// It also hands us that request's verified caller (see the /mcp guard at the bottom of this file).
function createServer(context: McpRequestContext) {
  const caller = context.authInfo?.extra?.caller as Caller | undefined;
  // The guard only lets a request through with a verified caller, so this never happens; if it
  // somehow did, we refuse to build a server rather than run tools for nobody in particular.
  if (!caller) throw new Error("No verified caller for this request");

  const server = new McpServer({ name: "learn-mcp-step-05", version: "1.0.0" });

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer a question about the user's company's sales: revenue, products, customers, cities, orders or prices. Use this whenever the user asks how the business is doing, who buys the most, what sells best, who stopped buying and so on. Pick the closest question from the list; if none fits, say so instead of guessing. Amounts are in Pakistani rupees. For a period such as 'last month', set from and to; the reply says which dates the data covers.",
      inputSchema: z.object({
        question: questionSchema.describe(
          "monthly_revenue: revenue and orders for each month, newest first. top_products: products by revenue. best_customers: customers by revenue. revenue_by_category. revenue_by_city: by the customer's city today. average_order_value: average, smallest and biggest order. biggest_orders: single orders by total. customers_who_stopped: bought before, but not in the last 60 days of the period. bought_together: pairs of products on the same order. price_changes: products sold at more than one price.",
        ),
        from: z.iso.date().optional().describe("First day to include, for example '2026-11-01'. Leave out to start at the first sale."),
        to: z.iso.date().optional().describe("Last day to include, for example '2026-11-30'. Leave out to end at the latest sale."),
        limit: z.number().int().min(1).max(50).default(12).describe("The most rows to return, 1 to 50"),
      }),
      outputSchema: answerOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => {
      // Dates written as YYYY-MM-DD sort correctly as text.
      if (input.from && input.to && input.from > input.to) {
        return errorResult(`from (${input.from}) is after to (${input.to}). Swap the two dates and try again.`);
      }
      return salesReply((db) => answerQuestion(db, caller.orgId, input));
    },
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Explain how the sales database is designed: its tables, columns, primary keys and foreign keys, and why each table exists. Use this when the user asks about the design, the tables or how the data is stored. It returns no sales figures; for those, use answer_business_question.",
      inputSchema: z.object({}),
      outputSchema: schemaOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => salesReply((db) => describeSchema(db, caller.orgId)),
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the old spreadsheet with the new tables",
      description:
        "Ask the old flat sales spreadsheet and the normalized tables the same question, and show where their answers differ and why: customers with several cities, and cells that hold several products. Use this when the user asks about the old spreadsheet, wrong or contradicting data, or why the data was reorganized. For normal sales questions, use answer_business_question.",
      inputSchema: z.object({
        question: comparisonSchema
          .default("revenue_by_city")
          .describe("revenue_by_city shows the effect of customers with several cities. revenue_by_product shows the effect of cells that hold several products."),
      }),
      outputSchema: compareOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }) => salesReply((db) => compareDesigns(db, caller.orgId, question)),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the user's company with their role (admin or member) and when they joined. Only company admins may use this; for anyone else it returns a permission error.",
      // No inputs at all: the company is the one the user connected with, so nothing here can point at another company.
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(memberSchema) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // Checked on every call, inside the server. Hiding the tool from members would not be enough:
      // anyone who knows its name can still call it, so the handler itself must refuse.
      if (caller.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: "Forbidden (403): only a company admin can list the company's members, and this user is a member. Ask an admin of the company if you need this list.",
            },
          ],
        };
      }
      const members = await listCompanyMembers(caller.orgId);
      const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}, joined ${m.joinedAt}`);
      return {
        content: [{ type: "text", text: [`${members.length} people in this company.`, ...lines].join("\n") }],
        structuredContent: { members },
      };
    },
  );

  return server;
}

// Created once, when the Worker starts. This is safe because it holds no request data.
const handler = createMcpHandler(createServer, { route: "/mcp" });

// The guard in front of /mcp. requireMcpAuth reads the Authorization header and checks the
// token's signature (with our own public keys), issuer, audience (it must be made for MCP_RESOURCE)
// and expiry. With no valid token it answers 401 and a WWW-Authenticate header pointing at
// /.well-known/oauth-protected-resource/mcp, which is how Claude and ChatGPT find where to sign in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const result = await resolveCaller(claims);
    if (!result.ok) {
      // The token is real, but the person may no longer use this company: 403 Forbidden, with the reason.
      return Response.json({ jsonrpc: "2.0", error: { code: -32003, message: result.reason }, id: null }, { status: 403 });
    }
    // Pass the caller to the MCP handler. The SDK hands it to createServer above, never to the model.
    const token = request.headers.get("authorization")?.replace(/^(Bearer|DPoP) /i, "") ?? "";
    return handler.fetch(request, {
      authInfo: {
        token,
        clientId: result.caller.clientId,
        scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
        expiresAt: claims.exp,
        resource: new URL(MCP_RESOURCE),
        extra: { caller: result.caller },
      },
    });
  },
  { resource: MCP_RESOURCE },
);

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // Better Auth: sign-in, OAuth (/api/auth/...) and the discovery documents (/.well-known/...)
    // that tell Claude and ChatGPT where to sign in and how to check our tokens.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    if (pathname === "/mcp") {
      // A browser asks first (OPTIONS) whether it may call /mcp at all. That question carries no
      // token and runs no tool, so it goes straight to the handler, which answers with CORS headers.
      if (request.method === "OPTIONS") return handler(request, env, ctx);
      return protectedMcp(request);
    }

    // The pages a person sees while connecting an app. Only GET: the pages post to /api/auth.
    if (request.method === "GET") {
      if (pathname === "/sign-in") return signInPage();
      if (pathname === "/select-company") return selectCompanyPage();
      if (pathname === "/consent") return consentPage();
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
