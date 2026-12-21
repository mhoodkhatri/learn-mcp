import { env } from "cloudflare:workers";
import { z } from "zod";

// The only tags a note can have. A fixed list stops "Call", "phone" and "phone call" all meaning the same thing.
export const tagSchema = z.enum(["call", "meeting", "follow_up", "other"]);

// Matches the IDs made by newId() below, so a made-up ID is refused before we look in the store.
export const noteIdSchema = z
  .string()
  .regex(/^\d{13}-[0-9a-f]{8}$/, "This is not a note ID. Call list_notes and copy the ID exactly as shown there.");

export const noteSummarySchema = z.object({
  id: noteIdSchema,
  title: z.string(),
  tag: tagSchema,
  createdAt: z.string(),
});
export const noteSchema = noteSummarySchema.extend({ body: z.string() });

export type Tag = z.infer<typeof tagSchema>;
export type NoteSummary = z.infer<typeof noteSummarySchema>;
export type Note = z.infer<typeof noteSchema>;

/** Whose notes: the caller's company and user, always taken from the verified token, never from tool input. */
export interface NoteOwner {
  orgId: string;
  userId: string;
}

// Every key starts with the owner's company and user, so one person's notes can never be
// reached, listed or deleted through another person's requests, even with a guessed note ID.
// Better Auth's IDs are letters and digits only, so they can't contain the ":" that separates the parts.
function notePrefix(owner: NoteOwner) {
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}

// KV lists keys in alphabetical order. Counting down from a big number makes newer notes sort first.
function newId(now: Date) {
  const countdown = String(9_999_999_999_999 - now.getTime()).padStart(13, "0");
  return `${countdown}-${crypto.randomUUID().slice(0, 8)}`;
}

export async function createNote(owner: NoteOwner, input: { title: string; body: string; tag: Tag }): Promise<Note> {
  const now = new Date();
  const note: Note = { id: newId(now), createdAt: now.toISOString(), ...input };
  const { body, ...summary } = note;
  // The summary is also saved as metadata, because KV returns metadata when it lists keys.
  // That lets listNotes() show titles without opening every note.
  await env.NOTES.put(notePrefix(owner) + note.id, JSON.stringify(note), { metadata: summary });
  return note;
}

export async function getNote(owner: NoteOwner, id: string): Promise<Note | null> {
  const saved = await env.NOTES.get(notePrefix(owner) + id, "json");
  return saved === null ? null : noteSchema.parse(saved);
}

// Returns the deleted note, or null when there was no such note, because KV itself stays silent about that.
export async function deleteNote(owner: NoteOwner, id: string): Promise<Note | null> {
  const note = await getNote(owner, id);
  if (note !== null) await env.NOTES.delete(notePrefix(owner) + id);
  return note;
}

// Looks at the owner's newest 1,000 notes, the most KV returns in one call. That is plenty for this step.
// Listing by the owner's prefix means KV only ever returns this person's keys.
export async function listNotes(owner: NoteOwner, options: { tag?: Tag; limit: number }) {
  const page = await env.NOTES.list({ prefix: notePrefix(owner) });
  const summaries = page.keys.map((key) => noteSummarySchema.parse(key.metadata));
  const matching = options.tag ? summaries.filter((note) => note.tag === options.tag) : summaries;
  return { notes: matching.slice(0, options.limit), total: matching.length };
}
