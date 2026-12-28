import { exports } from "cloudflare:workers";

// The address Better Auth thinks it lives at in tests (see cloudflare.config.ts).
const BASE = "http://localhost:5173";
const REDIRECT_URI = "http://localhost:6274/oauth/callback";

/** Sends a request to our Worker, keeping cookies like a browser would. */
export class Browser {
  private cookies = new Map<string, string>();

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("origin", BASE);
    if (!headers.has("accept")) headers.set("accept", "application/json");
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await exports.default.fetch(BASE + path, { ...init, headers, redirect: "manual" });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair.indexOf("=");
      this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }

  postJson(path: string, body: unknown) {
    return this.fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }
}

// PKCE: the app proves at the token step that it is the same app that started the sign-in.
async function pkcePair() {
  const verifier = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { verifier, challenge };
}

export async function redirectUrl(response: Response): Promise<URL> {
  const location = response.headers.get("location") ?? ((await response.json()) as { url?: string }).url;
  if (!location) throw new Error(`Expected a redirect, got ${response.status}`);
  return new URL(location, BASE);
}

export interface TestUser {
  email: string;
  token: string;
  userId: string;
  orgId: string;
  /** The app they connected, and what it uses to get a new access token when the old one runs out. */
  clientId: string;
  refreshToken: string;
  /** Their browser, still signed in, for tests of the web pages. */
  browser: Browser;
}

/** Registers a new app and starts connecting it, like Claude does. The person is then sent to `page`. */
export async function startConnecting(browser: Browser) {
  const { verifier, challenge } = await pkcePair();
  const registration = await browser.postJson("/api/auth/oauth2/register", {
    client_name: "Test client",
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid profile offline_access",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "test",
    resource: `${BASE}/mcp`,
  });
  const page = await redirectUrl(await browser.fetch(`/api/auth/oauth2/authorize?${query}`, { headers: { accept: "text/html" } }));
  return { clientId, verifier, page };
}

/** Presses Allow on the consent page, and swaps the code for tokens. */
export async function allow(browser: Browser, { clientId, verifier }: { clientId: string; verifier: string }, consentPage: URL) {
  const consent = await browser.postJson("/api/auth/oauth2/consent", { accept: true, oauth_query: consentPage.search.slice(1) });
  const callback = await redirectUrl(consent);
  const response = await askForToken(browser, { grant_type: "authorization_code", code: callback.searchParams.get("code") ?? "", redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: verifier });
  return (await response.json()) as { access_token: string; refresh_token: string };
}

export const askForToken = (browser: Browser, fields: Record<string, string>) =>
  browser.fetch("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...fields, resource: `${BASE}/mcp` }),
  });

/** What an access token says about the person and the company. */
export const readToken = (token: string) => JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { sub: string; org_id: string };

/**
 * Creates a user (with their personal company) and gets them an MCP access token,
 * by running the same OAuth flow Claude runs: register the app, sign up, approve, swap the code for a token.
 */
export async function signUpAndConnect(name: string): Promise<TestUser> {
  const email = `${name.toLowerCase().replace(/\W+/g, "-")}-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const browser = new Browser();
  const app = await startConnecting(browser);
  const signUp = await browser.postJson("/api/auth/sign-up/email", { name, email, password: "test-password-1234", oauth_query: app.page.search.slice(1) });
  const { access_token, refresh_token } = await allow(browser, app, await redirectUrl(signUp));
  const claims = readToken(access_token);
  return { email, token: access_token, refreshToken: refresh_token, clientId: app.clientId, userId: claims.sub, orgId: claims.org_id, browser };
}

/** Sends any MCP request as the given user, and returns the whole reply. */
export async function rpcAs(user: TestUser, method: string, params: Record<string, unknown> = {}) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(data ? data.slice("data: ".length) : body) as { result?: Record<string, unknown>; error?: { code: number; message: string } };
}

/** Calls one MCP tool as the given user, and returns its text, structured result and error flag. */
export async function callToolAs(user: TestUser, name: string, args: Record<string, unknown> = {}) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${user.token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  if (response.status !== 200) throw new Error(`tools/call ${name} answered ${response.status}: ${await response.text()}`);
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data: "));
  if (!data) throw new Error(`No data line in the reply: ${body}`);
  const result = JSON.parse(data.slice("data: ".length)).result;
  return { text: result.content[0].text as string, data: result.structuredContent, isError: result.isError === true };
}
