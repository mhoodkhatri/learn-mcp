import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

// The address Better Auth thinks it lives at in tests (see cloudflare.config.ts).
const BASE = "http://localhost:5173";
// The one return address our test app registers.
const REGISTERED = "http://localhost:6274/oauth/callback";

/** Registers a test app that may only be sent back to REGISTERED, and returns its client ID. */
async function registerApp(): Promise<string> {
  const response = await exports.default.fetch(`${BASE}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({
      client_name: "Redirect test app",
      redirect_uris: [REGISTERED],
      token_endpoint_auth_method: "none",
    }),
  });
  return ((await response.json()) as { client_id: string }).client_id;
}

/** Starts a sign-in for that app, asking to be sent back to `returnTo`, and returns where the server sends the browser. */
async function startSignIn(clientId: string, returnTo: string): Promise<URL> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: returnTo,
    scope: "openid",
    state: "test",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  });
  const response = await exports.default.fetch(`${BASE}/api/auth/oauth2/authorize?${query}`, {
    headers: { accept: "text/html" },
    redirect: "manual",
  });
  const location = response.headers.get("location");
  if (!location) throw new Error(`Expected a redirect, got ${response.status}`);
  return new URL(location, BASE);
}

it("sends the browser to our sign-in page when the return address is the registered one", async () => {
  const where = await startSignIn(await registerApp(), REGISTERED);
  expect(where.pathname).toBe("/sign-in");
});

it("refuses a return address the app never registered, and never sends the browser there", async () => {
  const where = await startSignIn(await registerApp(), "https://evil.example/steal");

  // The browser goes to our own error page, not to evil.example.
  expect(where.origin).toBe(BASE);
  expect(where.pathname).toBe("/api/auth/error");
  expect(where.searchParams.get("error")).toBe("invalid_redirect");
});
