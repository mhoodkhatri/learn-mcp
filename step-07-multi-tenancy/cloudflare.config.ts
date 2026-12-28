import { bindings, defineConfig } from "cf/config";
// Importing the Worker (not just naming its file) lets TypeScript see what it exports.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// A function, so the config can tell local development (and tests) from a real deploy.
export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-07",
    // The newest date the installed local runtime (workerd) supports. This step was created on 2026-12-27.
    compatibilityDate: "2026-12-24",
    entrypoint,
    env: {
      // The sign-in database: users, sessions, companies, members and registered apps.
      // Better Auth reads and writes it as env.AUTH_DB. Business data never goes here.
      AUTH_DB: bindings.d1({ id: "f2dbcfae-c8d1-4591-85e7-e1920bda5fbb" }),
      // This server's public address, used in sign-in links and as the token issuer.
      // In `npm run dev` and the tests it is the local address instead, because sign-in links must
      // point back to the server the browser is really talking to.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" || mode === "test"
          ? "http://localhost:5173"
          : "https://learn-mcp-step-07.m-hoodkhatri7.workers.dev",
      ),
      // Signs sessions and sign-in links. The value is set outside the code:
      // .dev.vars locally, `cf workers secrets update` once deployed.
      BETTER_AUTH_SECRET: bindings.secret(),
      // The way to the business data: Hyperdrive, which logs in to the step-07 Neon branch as sales_connector.
      // The password is stored inside Hyperdrive. This ID only names the setup, so it isn't a secret.
      // `npm run dev` and the tests skip Hyperdrive and use the connection string in .env or from vitest.config.ts.
      HYPERDRIVE: bindings.hyperdrive({ id: "2ed566412b4e406d9798fec6f8789787" }),
      // The large retailer's own database: the step-07 branch of the Neon project learn-mcp-retailer, with the same role.
      HYPERDRIVE_RETAILER: bindings.hyperdrive({ id: "8d6609f592254613be8bf9d525898970" }),
      // A quick copy of each company's settings (src/settings.ts). Neon keeps the real ones.
      SETTINGS_CACHE: bindings.kv({ id: "1a8fa4c1d8e74209ae4087c0db6f308d" }),
    },
  },
}));
