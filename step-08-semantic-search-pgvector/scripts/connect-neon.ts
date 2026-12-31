// Fills this step's git-ignored secret files with their Neon connection strings, and builds the tables.
// Run it yourself, in your own terminal, with `npm run connect-neon`. It opens your browser to sign in to Neon.
// The strings hold passwords, so they go straight from Neon into the files and are never shown.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const folder = join(import.meta.dirname, "..");
const NEON = "npx -y neonctl@9.26.0"; // Neon's own command-line tool
// Project IDs only name the projects. They are not secret.
const MAIN = "curly-credit-44094286"; // learn-mcp-2
const RETAILER = "odd-brook-74462829"; // learn-mcp-retailer

type Slot = { file: string; name: string; project: string; branch: string };

// The owner's strings: only the scripts and tests use them, never the server.
const OWNER: Slot[] = [
  { file: ".dev.vars.owner-dev", name: "DATABASE_URL", project: MAIN, branch: "step-08-dev" },
  { file: ".dev.vars.owner-dev", name: "DATABASE_URL_RETAILER", project: RETAILER, branch: "step-08-dev" },
  { file: ".dev.vars.owner-step", name: "DATABASE_URL", project: MAIN, branch: "step-08" },
  { file: ".dev.vars.owner-step", name: "DATABASE_URL_RETAILER", project: RETAILER, branch: "step-08" },
  { file: ".dev.vars.neon-test", name: "NEON_TEST_BRANCH_URL", project: MAIN, branch: "step-08-test" },
];
// The server's own strings, for `npm run dev`. Its role, sales_connector, can't skip row-level security.
const HYPERDRIVE = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
const CONNECTOR: Slot[] = [
  { file: ".env", name: HYPERDRIVE, project: MAIN, branch: "step-08-dev" },
  { file: ".env", name: `${HYPERDRIVE}_RETAILER`, project: RETAILER, branch: "step-08-dev" },
];

/** Runs a command in the step folder and shows its output. Every command here is fixed text, never outside input. */
function run(command: string, tries = 1): void {
  for (let left = tries; left > 0; left--) {
    if (spawnSync(command, { cwd: folder, shell: true, stdio: "inherit" }).status === 0) return;
    if (left > 1) console.log("That didn't work. Trying again...");
  }
  throw new Error(`This command failed: ${command}`);
}

/** Replaces PASTE-HERE with the real string. A line that is already filled in stays as it is. */
function fill({ file, name, project, branch }: Slot, role: string, extra = ""): void {
  const path = join(folder, file);
  const text = readFileSync(path, "utf8");
  if (!text.includes(`${name}=PASTE-HERE`)) return console.log(`Already filled in: ${file}, ${name}`);
  // stdout is kept in memory instead of being shown, because it holds the password.
  const command = `${NEON} connection-string ${branch} --project-id ${project} --role-name ${role} --database-name neondb ${extra}`;
  const { status, stdout } = spawnSync(command, { cwd: folder, shell: true, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  const value = stdout.trim();
  if (status !== 0 || !/^postgres(ql)?:\/\/\S+$/.test(value)) throw new Error(`Neon gave no connection string for ${file}, ${name}.`);
  // A function as the replacement, so a "$" in a password is never treated as a special code.
  writeFileSync(path, text.replace(`${name}=PASTE-HERE`, () => `${name}=${value}`));
  console.log(`Filled in: ${file}, ${name}`);
}

try {
  run(`${NEON} login`);
  for (const slot of OWNER) fill(slot, "neondb_owner");
  // The migrations also create the sales_connector role, so they must run before we ask for its strings.
  // They may be repeated safely: a file that already ran is skipped.
  run("npm run migrate:all", 3);
  run("npm run migrate:all:step", 3);
  for (const slot of CONNECTOR) fill(slot, "sales_connector", "--pooled");
  console.log("\nAll done. You can go back to Claude and write: done");
} catch (error) {
  console.error(`\n${(error as Error).message}\nNothing is lost: fix the problem and run this again.`);
  process.exitCode = 1;
}
