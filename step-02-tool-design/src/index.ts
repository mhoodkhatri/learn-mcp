import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createNote, deleteNote, getNote, listNotes, noteIdSchema, tagSchema } from "./notes.ts";

const idInput = noteIdSchema.describe(
  "The note's ID, copied exactly from list_notes or create_note, for example '8202500000000-1a2b3c4d'",
);

// The handler calls this factory for every request, so no two requests share a server.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List saved account notes about customers, newest first. Use this to browse or find notes, or to get a note's ID. Returns each note's ID, title, tag and date, not its full text; to read the full text, use get_note.",
      inputSchema: z.object({
        tag: tagSchema.optional().describe("Only return notes with this tag. Leave out for all notes."),
        limit: z.number().int().min(1).max(50).default(10).describe("The most notes to return, 1 to 50"),
      }),
    },
    async ({ tag, limit }) => {
      const { notes, total } = await listNotes({ tag, limit });
      const lines = notes.map((note) => `- ${note.title} [${note.tag}] ${note.createdAt} (id: ${note.id})`);
      const text = [`Showing ${notes.length} of ${total} notes.`, ...lines].join("\n");
      return { content: [{ type: "text", text }] };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read a note",
      description:
        "Read one saved account note in full, including its body text. Use this when you already have the note's ID; to find the ID, use list_notes.",
      inputSchema: z.object({ id: idInput }),
    },
    async ({ id }) => {
      const note = await getNote(id);
      if (!note) return { isError: true, content: [{ type: "text", text: "Note not found." }] };
      const text = `${note.title} [${note.tag}] ${note.createdAt}\n\n${note.body}`;
      return { content: [{ type: "text", text }] };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save a new note",
      description:
        "Save a new account note about a customer, such as what was said on a call or what to do next. Use this when the user asks to note, save, record or remember something. Returns the new note's ID. It cannot change an existing note.",
      inputSchema: z.object({
        title: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("A short title naming the customer, for example 'Called Ali at Karachi Foods'"),
        body: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .describe("The details in full, for example 'Wants a price list on Friday'"),
        tag: tagSchema.describe(
          "The kind of note: 'call' for a phone call, 'meeting' for a visit or meeting, 'follow_up' for something still to do, 'other' for anything else",
        ),
      }),
    },
    async (input) => {
      const note = await createNote(input);
      return { content: [{ type: "text", text: `Saved "${note.title}" (id: ${note.id}).` }] };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one saved account note. This cannot be undone. Use this only when the user asks to delete or remove a note; to find its ID, use list_notes.",
      inputSchema: z.object({ id: idInput }),
    },
    async ({ id }) => {
      const deleted = await deleteNote(id);
      if (!deleted) return { isError: true, content: [{ type: "text", text: "Note not found." }] };
      return { content: [{ type: "text", text: `Deleted note ${id}.` }] };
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
