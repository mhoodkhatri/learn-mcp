import { bindings, defineConfig } from "cf/config";
// Importing the Worker (not just naming its file) lets TypeScript see what it exports.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// A function, so the config can tell local development (and tests) from a real deploy.
export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-08",
    // The newest date the installed local runtime (workerd) supports. This step was created on 2026-12-31.
    compatibilityDate: "2026-12-24",
    entrypoint,
    env: {
      // The sign-in database: users, sessions, companies, members and registered apps.
      // Better Auth reads and writes it as env.AUTH_DB. Business data never goes here.
      AUTH_DB: bindings.d1({ id: "6a911a0d-b1db-49e0-b23a-c6936c476709" }),
      // This server's public address, used in sign-in links and as the token issuer.
      // In `npm run dev` and the tests it is the local address instead, because sign-in links must
      // point back to the server the browser is really talking to.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" || mode === "test"
          ? "http://localhost:5173"
          : "https://learn-mcp-step-08.m-hoodkhatri7.workers.dev",
      ),
      // Signs sessions and sign-in links. The value is set outside the code:
      // .dev.vars locally, `cf workers secrets update` once deployed.
      BETTER_AUTH_SECRET: bindings.secret(),
      // The way to the business data: Hyperdrive, which logs in to the step-08 branch of the Neon project learn-mcp-2 as sales_connector.
      // The password is stored inside Hyperdrive. This ID only names the setup, so it isn't a secret.
      // `npm run dev` and the tests skip Hyperdrive and use the connection string in .env or from vitest.config.ts.
      HYPERDRIVE: bindings.hyperdrive({ id: "d84ab77403ef4a3c97d837f343dd2f42" }),
      // The large retailer's own database: the step-08 branch of the Neon project learn-mcp-retailer, with the same role.
      HYPERDRIVE_RETAILER: bindings.hyperdrive({ id: "5eb5a617f2014bfea2e13b2140cafe84" }),
      // Cloudflare's AI models. We use one, bge-m3, to turn texts into embeddings (src/embed.ts).
      // The model only runs at Cloudflare, so `npm run dev` must call the real one too. This changes nothing in a deploy.
      AI: bindings.ai({ dev: { remote: true } }),
      // Which embedder the server uses. The tests use a small fake one, so they need no internet for this.
      EMBEDDER: bindings.text(mode === "test" ? "test" : "workers-ai"),
      // A quick copy of each company's settings (src/settings.ts). Neon keeps the real ones.
      SETTINGS_CACHE: bindings.kv({ id: "10e67e025e6b4a0dacee0699c5ac66f6" }),
    },
  },
}));
