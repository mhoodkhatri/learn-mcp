import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  createNote,
  deleteNote,
  getNote,
  listNotes,
  noteIdSchema,
  noteSchema,
  noteSummarySchema,
  tagSchema,
} from "./notes.ts";

const idInput = noteIdSchema.describe(
  "The note's ID, copied exactly from list_notes or create_note, for example '8202500000000-1a2b3c4d'",
);

// An error the model can act on: what went wrong, then what to do next.
function noteNotFound(id: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `No note has the ID ${id}. It may have been deleted. Call list_notes to see the notes that exist and their IDs.`,
      },
    ],
  };
}

// The handler calls this factory for every request, so no two requests share a server.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "Find what a customer or contact said, asked for or wants, and by when, in the user's saved account notes. Use this for questions about a person or company, or to browse notes. Lists notes newest first, with each one's ID, title, tag and date; to read the full text, use get_note.",
      inputSchema: z.object({
        tag: tagSchema.optional().describe("Only return notes with this tag. Leave out for all notes."),
        limit: z.number().int().min(1).max(50).default(10).describe("The most notes to return, 1 to 50"),
      }),
      outputSchema: z.object({
        notes: z.array(noteSummarySchema),
        total: z.number().int().describe("How many notes match, including any not returned"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ tag, limit }) => {
      const { notes, total } = await listNotes({ tag, limit });
      const lines = notes.map((note) => `- ${note.title} [${note.tag}] ${note.createdAt} (id: ${note.id})`);
      const text = [`Showing ${notes.length} of ${total} notes.`, ...lines].join("\n");
      return { content: [{ type: "text", text }], structuredContent: { notes, total } };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read a note",
      description:
        "Read what a customer or contact said, asked for or wants, and by when, from one saved account note in full. Use this when you already have the note's ID; to find the ID, use list_notes.",
      inputSchema: z.object({ id: idInput }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await getNote(id);
      if (!note) return noteNotFound(id);
      const text = `${note.title} [${note.tag}] ${note.createdAt}\n\n${note.body}`;
      return { content: [{ type: "text", text }], structuredContent: note };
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
      outputSchema: noteSchema,
      // It only adds a note, so nothing can be lost.
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      const note = await createNote(input);
      return {
        content: [{ type: "text", text: `Saved "${note.title}" (id: ${note.id}).` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one saved account note. This cannot be undone. Use this only when the user asks to delete or remove a note; to find its ID, use list_notes.",
      inputSchema: z.object({ id: idInput }),
      outputSchema: z.object({ deleted: noteSummarySchema }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await deleteNote(id);
      if (!note) return noteNotFound(id);
      const { body, ...deleted } = note;
      return {
        content: [{ type: "text", text: `Deleted "${note.title}" (id: ${id}).` }],
        structuredContent: { deleted },
      };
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
