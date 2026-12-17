import { env, exports } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";

// Sends one real MCP request to the Worker and returns the tool's result.
async function callTool(name: string, args: Record<string, unknown>) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // Real clients always send Host, and the handler refuses requests without it.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(response.status).toBe(200);

  // The reply is an event stream, and the JSON is on the line that starts with "data: ".
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data: "));
  if (!data) throw new Error(`No data line in the reply: ${body}`);
  const { result } = JSON.parse(data.slice("data: ".length));
  return { text: result.content[0].text as string, isError: result.isError === true };
}

async function saveNote(title: string, tag = "call") {
  const { text } = await callTool("create_note", { title, body: `Details of ${title}`, tag });
  const id = text.match(/id: ([\w-]+)/)?.[1];
  if (!id) throw new Error(`No ID in the reply: ${text}`);
  return id;
}

// Start every test with an empty store, so no test depends on another.
beforeEach(async () => {
  const { keys } = await env.NOTES.list();
  await Promise.all(keys.map((key) => env.NOTES.delete(key.name)));
});

it("saves a note that a later request can read in full", async () => {
  const id = await saveNote("Called Ali at Karachi Foods");
  const { text } = await callTool("get_note", { id });
  expect(text).toContain("Called Ali at Karachi Foods");
  expect(text).toContain("Details of Called Ali at Karachi Foods");
});

it("lists the newest note first, without the full text", async () => {
  await saveNote("Older");
  await new Promise((resolve) => setTimeout(resolve, 5));
  await saveNote("Newer");
  const { text } = await callTool("list_notes", {});
  expect(text.indexOf("Newer")).toBeLessThan(text.indexOf("Older"));
  expect(text).not.toContain("Details of");
});

it("filters by tag and says how many notes it left out", async () => {
  await saveNote("Call one");
  await saveNote("Call two");
  await saveNote("Visit", "meeting");
  const { text } = await callTool("list_notes", { tag: "call", limit: 1 });
  expect(text).toContain("Showing 1 of 2 notes.");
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
