import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// The handler calls this factory for every request, so no two requests share a server.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for one person. Use this when the user asks to greet or say hello to someone by name.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("The person's name, for example 'Ayesha'"),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in one timezone. Use this when the user asks what time or date it is now, in general or in a particular place.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .default("UTC")
          .describe("IANA timezone name, for example 'Asia/Karachi' or 'Europe/London'. Defaults to UTC."),
      }),
      outputSchema: z.object({ timezone: z.string(), localTime: z.string(), utc: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const now = new Date();
      try {
        const localTime = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: timezone,
        }).format(now);
        return {
          content: [{ type: "text", text: `${localTime} (${timezone})` }],
          structuredContent: { timezone, localTime, utc: now.toISOString() },
        };
      } catch {
        // Intl throws on an unknown timezone. Say how to fix it, so the model can try again.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown timezone "${timezone}". Use an IANA name such as "Asia/Karachi" or "UTC".`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Created once, when the Worker starts. This is safe because it holds no request data.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
