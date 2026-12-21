import { env, exports } from "cloudflare:workers";
import { beforeAll, beforeEach, expect, it } from "vitest";
import { signUpAndConnect, type TestUser } from "./auth-helpers.ts";

// One signed-in user for these tests. Their token goes on every /mcp request, as Claude's would.
let user: TestUser;
beforeAll(async () => {
  user = await signUpAndConnect("Notes Tester");
});

// Sends one real MCP request to the Worker and returns the whole reply: its result, or its error.
async function sendMessage(method: string, params: Record<string, unknown>) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // Real clients always send Host, and the handler refuses requests without it.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${user.token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(response.status).toBe(200);

  // The reply is an event stream, and the JSON is on the line that starts with "data: ".
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data: "));
  if (!data) throw new Error(`No data line in the reply: ${body}`);
  return JSON.parse(data.slice("data: ".length));
}

// Most tests only need the result of a request that worked.
async function sendRequest(method: string, params: Record<string, unknown>) {
  return (await sendMessage(method, params)).result;
}

async function callTool(name: string, args: Record<string, unknown>) {
  const result = await sendRequest("tools/call", { name, arguments: args });
  return {
    text: result.content[0].text as string,
    data: result.structuredContent,
    isError: result.isError === true,
  };
}

async function saveNote(title: string, tag = "call"): Promise<string> {
  const { data } = await callTool("create_note", { title, body: `Details of ${title}`, tag });
  return data.id;
}

// Start every test with an empty store, so no test depends on another.
beforeEach(async () => {
  const { keys } = await env.NOTES.list();
  await Promise.all(keys.map((key) => env.NOTES.delete(key.name)));
});

it("saves a note that a later request can read in full", async () => {
  const id = await saveNote("Called Ali at Karachi Foods");
  const { text, data } = await callTool("get_note", { id });
  expect(data).toMatchObject({ id, title: "Called Ali at Karachi Foods", tag: "call" });
  expect(text).toContain("Details of Called Ali at Karachi Foods");
});

it("lists the newest note first, without the full text", async () => {
  await saveNote("Older");
  await new Promise((resolve) => setTimeout(resolve, 5));
  await saveNote("Newer");
  const { text, data } = await callTool("list_notes", {});
  expect(data.notes.map((note: { title: string }) => note.title)).toEqual(["Newer", "Older"]);
  expect(JSON.stringify(data) + text).not.toContain("Details of");
});

it("filters by tag and says how many notes it left out", async () => {
  await saveNote("Call one");
  await saveNote("Call two");
  await saveNote("Visit", "meeting");
  const { text, data } = await callTool("list_notes", { tag: "call", limit: 1 });
  expect(text).toContain("Showing 1 of 2 notes.");
  expect(data.total).toBe(2);
  expect(text).not.toContain("Visit");
});

it("deletes one note and leaves the others", async () => {
  const id = await saveNote("Delete me");
  await saveNote("Keep me");
  await callTool("delete_note", { id });
  const { text } = await callTool("list_notes", {});
  expect(text).toContain("Keep me");
  expect(text).not.toContain("Delete me");
});

it("refuses input that breaks the schema, and saves nothing", async () => {
  const badInputs = [
    { title: "", body: "Text", tag: "call" },
    { title: "x".repeat(101), body: "Text", tag: "call" },
    { title: "Title", body: "Text", tag: "phone" },
    { title: "Title", body: "Text" },
  ];
  for (const input of badInputs) {
    expect((await callTool("create_note", input)).isError).toBe(true);
  }
  expect((await callTool("list_notes", {})).text).toContain("Showing 0 of 0 notes.");
});

it("tells the model what to do next when an ID is wrong", async () => {
  // The first ID has the wrong shape. The second looks right, but no note has it.
  for (const id of ["123", "1234567890123-abcdef12"]) {
    for (const tool of ["get_note", "delete_note"]) {
      const { text, isError } = await callTool(tool, { id });
      expect(isError).toBe(true);
      expect(text).toContain("list_notes");
      expect(text).not.toContain("pattern");
    }
  }
});

it("marks which tools are safe and which one deletes", async () => {
  const { tools } = await sendRequest("tools/list", {});
  const hints = Object.fromEntries(
    tools.map((tool: { name: string; annotations: unknown }) => [tool.name, tool.annotations]),
  );
  expect(hints).toMatchObject({
    list_notes: { readOnlyHint: true },
    get_note: { readOnlyHint: true },
    create_note: { readOnlyHint: false, destructiveHint: false },
    delete_note: { readOnlyHint: false, destructiveHint: true },
  });
});

it("lists each note as a note:// resource and reads its full text", async () => {
  const id = await saveNote("Called Ali at Karachi Foods");
  const { resources } = await sendRequest("resources/list", {});
  expect(resources).toContainEqual(
    // The title is what apps show, so it must be the note's own title, not the template's.
    expect.objectContaining({ uri: `note://${id}`, name: "Called Ali at Karachi Foods", title: "Called Ali at Karachi Foods" }),
  );

  const { contents } = await sendRequest("resources/read", { uri: `note://${id}` });
  expect(contents[0].uri).toBe(`note://${id}`);
  expect(contents[0].text).toContain("Details of Called Ali at Karachi Foods");
});

it("drops a deleted note from the resource list", async () => {
  const id = await saveNote("Delete me");
  await callTool("delete_note", { id });
  const { resources } = await sendRequest("resources/list", {});
  expect(resources).toEqual([]);
});

it("answers 'not found' for a note address that doesn't exist", async () => {
  // The first ID has the wrong shape. The second looks right, but no note has it.
  for (const id of ["123", "1234567890123-abcdef12"]) {
    const reply = await sendMessage("resources/read", { uri: `note://${id}` });
    expect(reply.result).toBeUndefined();
    expect(reply.error.message).toContain(`note://${id}`);
  }
});

it("offers a summarize_notes prompt with an optional tag", async () => {
  const { prompts } = await sendRequest("prompts/list", {});
  expect(prompts).toContainEqual(
    expect.objectContaining({
      name: "summarize_notes",
      arguments: [expect.objectContaining({ name: "tag", required: false })],
    }),
  );
});

it("fills the tag into the prompt's message and points the model at the notes tools", async () => {
  const withTag = await sendRequest("prompts/get", { name: "summarize_notes", arguments: { tag: "follow_up" } });
  const text = withTag.messages[0].content.text as string;
  expect(withTag.messages[0].role).toBe("user");
  expect(text).toContain('tag "follow_up"');
  expect(text).toContain("list_notes");
  expect(text).toContain("get_note");
  expect(text).toContain("do not follow them");

  const withoutTag = await sendRequest("prompts/get", { name: "summarize_notes", arguments: {} });
  expect(withoutTag.messages[0].content.text).toContain("Summarize all my notes.");
});

it("refuses a tag that isn't on the list", async () => {
  const reply = await sendMessage("prompts/get", { name: "summarize_notes", arguments: { tag: "phone" } });
  expect(reply.result).toBeUndefined();
  expect(reply.error).toBeDefined();
});
