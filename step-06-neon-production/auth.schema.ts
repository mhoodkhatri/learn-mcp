// Only for Better Auth's CLI (`npm run auth:schema`), never deployed.
//
// The CLI runs in Node, so it can't load src/auth.ts, which needs the Workers runtime
// (cloudflare:workers). The tables Better Auth needs depend only on which plugins are on,
// not on their callbacks, so this file lists the same plugins with placeholder settings.
// Keep this plugin list in step with src/auth.ts whenever you add or remove a plugin.
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { DatabaseSync } from "node:sqlite";

export const auth = betterAuth({
  baseURL: "http://localhost:5173",
  // An empty in-memory SQLite database (built into Node), which the CLI compares the plugins against.
  // D1 is SQLite too, so the SQL it writes runs on D1 unchanged.
  database: new DatabaseSync(":memory:"),
  emailAndPassword: { enabled: true },
  plugins: [
    organization(),
    jwt(),
    mcp({ resource: "http://localhost:5173/mcp", loginPage: "/sign-in", consentPage: "/consent" }),
    cimd({ fetchClientMetadataResource: fetch, metadataProfile: "mcp-2026-07-28" }),
  ],
});
