// Makes this step's two Hyperdrive setups at Cloudflare, and writes their IDs into cloudflare.config.ts.
// Run it yourself, in your own terminal, with `npm run create-hyperdrive`, once before the first deploy.
// The requests hold database passwords, so they go straight from Neon to Cloudflare and are never shown or saved.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const folder = join(import.meta.dirname, "..");
const config = join(folder, "cloudflare.config.ts");
const NEON = "npx -y neonctl@9.26.0";
const EMPTY = "0".repeat(32); // the placeholder ID in cloudflare.config.ts
// Project IDs only name the projects. They are not secret.
const SETUPS = [
  { binding: "HYPERDRIVE", name: "learn-mcp-step-08", project: "curly-credit-44094286" }, // learn-mcp-2
  { binding: "HYPERDRIVE_RETAILER", name: "learn-mcp-step-08-retailer", project: "odd-brook-74462829" }, // learn-mcp-retailer
];

/** What Cloudflare needs to log in to one database as the server's own role. */
export function requestFor(name: string, connectionString: string) {
  const url = new URL(connectionString);
  return {
    name,
    origin: { scheme: "postgres", host: url.hostname, port: 5432, database: url.pathname.slice(1), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password) },
    // Hyperdrive's cache doesn't know about companies, so a cached answer could reach the wrong one.
    caching: { disabled: true },
  };
}

/** Runs cf without a shell, so no character in a password is treated as a command. */
const cf = (...args: string[]) => spawnSync(process.execPath, [join(folder, "node_modules/cf/bin/cf"), ...args], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

if (import.meta.main) {
  try {
    if (spawnSync(`${NEON} login`, { cwd: folder, shell: true, stdio: "inherit" }).status !== 0) throw new Error("The Neon sign-in didn't work.");
    for (const { binding, name, project } of SETUPS) {
      const placeholder = `${binding}: bindings.hyperdrive({ id: "${EMPTY}" })`;
      if (!readFileSync(config, "utf8").includes(placeholder)) {
        console.log(`Already done: ${name}`);
        continue;
      }
      const neon = spawnSync(`${NEON} connection-string step-08 --project-id ${project} --role-name sales_connector --database-name neondb`, { cwd: folder, shell: true, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
      if (neon.status !== 0 || !/^postgres(ql)?:\/\/\S+$/.test(neon.stdout.trim())) throw new Error(`Neon gave no connection string for ${name}.`);

      const made = cf("hyperdrive", "create", "--body", JSON.stringify(requestFor(name, neon.stdout.trim())));
      const id = /"id":\s*"([0-9a-f]{32})"/.exec(made.stdout)?.[1];
      // Cloudflare's own message could repeat the request, so we don't show it.
      if (made.status !== 0 || !id) throw new Error(`Cloudflare didn't make ${name}. Ask Claude to check if it already exists.`);
      writeFileSync(config, readFileSync(config, "utf8").replace(placeholder, `${binding}: bindings.hyperdrive({ id: "${id}" })`));
      console.log(`Made ${name}, and saved its ID in cloudflare.config.ts`);
    }
    console.log("\nAll done. You can go back to Claude and write: done");
  } catch (error) {
    console.error(`\n${(error as Error).message}`);
    process.exitCode = 1;
  }
}
