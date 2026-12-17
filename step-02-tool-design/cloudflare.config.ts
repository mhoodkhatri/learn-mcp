import { defineConfig } from "cf/config";
// Importing the Worker (not just naming its file) lets TypeScript see what it exports.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-02",
    // The day this step was created, in UTC. Cloudflare rejects a date in the future.
    compatibilityDate: "2026-12-17",
    entrypoint,
  },
});
