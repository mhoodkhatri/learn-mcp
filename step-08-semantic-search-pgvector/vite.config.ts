import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Vite bundles the code. The plugin makes it build for, and run in, the Workers runtime.
export default defineConfig({
  plugins: [cloudflare()],
});
