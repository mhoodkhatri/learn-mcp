import { bindings, defineConfig } from "cf/config";
// Importing the Worker (not just naming its file) lets TypeScript see what it exports.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// A function, so the config can tell local development (and tests) from a real deploy.
export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-04",
    // The day this step was created, in UTC. Cloudflare rejects a date in the future.
    compatibilityDate: "2026-12-21",
    entrypoint,
    env: {
      // The code reaches the notes store as env.NOTES. The ID says which store; it is not a secret.
      NOTES: bindings.kv({ id: "d6122e6e9bb943c9a9b62dd71571e33b" }),
      // The sign-in database: users, sessions, companies, members and registered apps.
      // Better Auth reads and writes it as env.AUTH_DB. Business data never goes here.
      AUTH_DB: bindings.d1({ id: "f971cb57-b546-431f-91aa-7057729a1c28" }),
      // This server's public address, used in sign-in links and as the token issuer.
      // In `npm run dev` and the tests it is the local address instead, because sign-in links must
      // point back to the server the browser is really talking to.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" || mode === "test"
          ? "http://localhost:5173"
          : "https://learn-mcp-step-04.m-hoodkhatri7.workers.dev",
      ),
      // Signs sessions and sign-in links. The value is set outside the code:
      // .dev.vars locally, `cf workers secrets update` once deployed.
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
}));
