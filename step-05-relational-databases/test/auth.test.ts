import { env, exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import { signUpAndConnect } from "./auth-helpers.ts";
import { auth } from "../src/auth.ts";

// A tools/list request to /mcp, with whatever Authorization header the test gives it.
function listTools(authorization?: string) {
  const headers: Record<string, string> = {
    host: "localhost",
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (authorization) headers.authorization = authorization;
  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
}

it("answers 401 without a token and points the app to where it can sign in", async () => {
  const response = await listTools();
  expect(response.status).toBe(401);
  // This header is how Claude and ChatGPT discover our sign-in server (protected-resource discovery).
  expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");
});

it("publishes the discovery document that the 401 points to", async () => {
  const response = await exports.default.fetch("http://localhost:5173/.well-known/oauth-protected-resource/mcp");
  const metadata = (await response.json()) as { resource: string; authorization_servers: string[] };
  expect(metadata.resource).toBe("http://localhost:5173/mcp");
  expect(metadata.authorization_servers).toEqual(["http://localhost:5173/api/auth"]);
});

it("refuses a made-up or tampered token", async () => {
  const { token } = await signUpAndConnect("Tamper Tester");
  const [header, payload, signature] = token.split(".");
  // Change the first character of the signature: the token no longer matches our key.
  // (Not the last one: some of its bits are ignored, so changing it can leave the signature the same.)
  const tampered = `${header}.${payload}.${signature.startsWith("A") ? "B" : "A"}${signature.slice(1)}`;
  expect((await listTools(`Bearer ${tampered}`)).status).toBe(401);
  expect((await listTools("Bearer not-a-real-token")).status).toBe(401);
});

it("lets a signed-in user in, with their own company in the token", async () => {
  const user = await signUpAndConnect("Ayesha");
  expect(user.orgId).toBeTruthy();
  expect((await listTools(`Bearer ${user.token}`)).status).toBe(200);
});

it("stops a user on their next call once they are removed from the company", async () => {
  const user = await signUpAndConnect("Bilal");
  expect((await listTools(`Bearer ${user.token}`)).status).toBe(200);

  // An admin removes Bilal from the company. His token hasn't expired, but membership is checked on every request.
  await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(user.userId, user.orgId).run();

  const response = await listTools(`Bearer ${user.token}`);
  expect(response.status).toBe(403);
  expect(await response.text()).toContain("no longer a member");
});

// ---- Tokens signed with OUR real key, but wrong in one way ----
// auth.api.signJWT signs any claims with the server's own key. That lets a test make a token
// that passes the signature check, so we can prove the OTHER checks (audience, expiry) also run.

/** Reads the claims (the middle part) of a token, without checking it. */
function claimsOf(token: string): Record<string, unknown> {
  const middle = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(middle)) as Record<string, unknown>;
}

/** Signs these claims with the server's real key and returns the new token. */
async function signWithOurKey(claims: Record<string, unknown>): Promise<string> {
  const { token } = await auth.api.signJWT({ body: { payload: claims } });
  return token;
}

it("accepts a token re-signed with our key when nothing is changed (control check)", async () => {
  const user = await signUpAndConnect("Control Tester");
  // Same claims, signed again by us: this must still work, so the next two tests fail only because of the one thing they change.
  const resigned = await signWithOurKey(claimsOf(user.token));
  expect((await listTools(`Bearer ${resigned}`)).status).toBe(200);
});

it("refuses a correctly signed token that was made for a different app (wrong audience)", async () => {
  const user = await signUpAndConnect("Audience Tester");
  const claims = { ...claimsOf(user.token), aud: "https://some-other-app.example/mcp" };
  expect((await listTools(`Bearer ${await signWithOurKey(claims)}`)).status).toBe(401);
});

it("refuses a correctly signed token that has expired", async () => {
  const user = await signUpAndConnect("Expiry Tester");
  const anHourAgo = Math.floor(Date.now() / 1000) - 3600;
  const claims = { ...claimsOf(user.token), iat: anHourAgo - 60, exp: anHourAgo };
  expect((await listTools(`Bearer ${await signWithOurKey(claims)}`)).status).toBe(401);
});
