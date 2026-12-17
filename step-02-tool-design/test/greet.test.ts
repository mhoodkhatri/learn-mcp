import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

// Sends one real MCP request to the Worker and returns the JSON-RPC reply.
async function callGreet(id: number, name: string) {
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
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });
  expect(response.status).toBe(200);

  // The reply is an event stream, and the JSON is on the line that starts with "data: ".
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data: "));
  if (!data) throw new Error(`No data line in the reply: ${body}`);
  return JSON.parse(data.slice("data: ".length));
}

it("gives each of 20 concurrent callers their own greeting", async () => {
  const names = Array.from({ length: 20 }, (_, i) => `Customer-${i}`);

  // Promise.all starts every call before waiting for any of them to finish.
  const replies = await Promise.all(names.map((name, i) => callGreet(i, name)));

  replies.forEach((reply, i) => {
    expect(reply.id).toBe(i);
    expect(reply.result.structuredContent.greeting).toBe(
      `Hello, ${names[i]}! Welcome to Stockroom.`,
    );
  });
});
