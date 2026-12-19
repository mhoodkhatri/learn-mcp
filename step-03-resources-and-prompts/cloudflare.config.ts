import { bindings, defineConfig } from "cf/config";
// Importing the Worker (not just naming its file) lets TypeScript see what it exports.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-03",
    // The day this step was created, in UTC. Cloudflare rejects a date in the future.
    compatibilityDate: "2026-12-19",
    entrypoint,
    env: {
      // The code reaches the notes store as env.NOTES. The ID says which store; it is not a secret.
      NOTES: bindings.kv({ id: "242c5b34926c4898b767d1411468f9b7" }),
    },
  },
});
