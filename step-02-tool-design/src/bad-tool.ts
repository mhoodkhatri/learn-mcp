import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNote } from "./notes.ts";

// BAD ON PURPOSE: this is create_note designed badly, to compare with the good one in index.ts.
// Nothing imports this file, so the live server never offers this tool. See COMPARISON.md.
export function registerBadTool(server: McpServer) {
  server.registerTool(
    // Vague name, and no title, description, output schema or annotations.
    "do_it",
    // Loose schema: one optional text field, with no hint about what belongs in it.
    { inputSchema: z.object({ data: z.string().optional() }) },
    async ({ data }) => {
      // The tool can't tell the title from the details, so it has to guess.
      const text = data ?? "";
      await createNote({ title: text, body: text, tag: "other" });
      // "ok" hides what was saved, and gives no ID for reading or deleting it later.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
