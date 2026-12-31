// Marks one person's email address as checked, after you have checked it yourself. Invitations need this,
// because the server can't send a confirmation email.
// Run it by hand with `npm run verify-email -- local <email>` or `npm run verify-email -- live <email>`.
// No MCP tool or web page can reach it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { z } from "zod";

export type Account = { id: string; name: string; emailVerified: number; createdAt: string };
/** Runs one SQL statement on the sign-in database. */
export type Query = (sql: string, params: string[]) => Promise<Account[]>;

/** Looks the account up, asks, and changes only that one account. Returns what happened. */
export async function verifyEmail(query: Query, input: string, confirm: (account: Account) => Promise<boolean>): Promise<string> {
  const email = z.email("That is not an email address.").parse(input).toLowerCase();
  const [account] = await query("SELECT id, name, emailVerified, createdAt FROM user WHERE email = ?", [email]);
  if (!account) throw new Error("Nobody has signed up with that address yet. Ask them to create their account first.");
  if (account.emailVerified) return "This address was already marked as verified. Nothing changed.";
  if (!(await confirm(account))) return "Stopped. Nothing changed.";
  // The address is checked again here, in case it changed while you were reading the question.
  const changed = await query("UPDATE user SET emailVerified = 1, updatedAt = ? WHERE id = ? AND email = ? RETURNING id", [new Date().toISOString(), account.id, email]);
  if (changed.length !== 1) throw new Error("The account changed in the meantime, so nothing was verified. Run this again.");
  return "Done. This address is now verified.";
}

// Only when this file is run directly, not when the tests import it.
if (import.meta.main) {
  const [where, email] = process.argv.slice(2);
  if ((where !== "local" && where !== "live") || !email) {
    console.error("Usage: npm run verify-email -- local <email>, or npm run verify-email -- live <email>");
    process.exit(1);
  }
  const root = join(import.meta.dirname, "..");
  const databaseId = /AUTH_DB: bindings\.d1\(\{ id: "([0-9a-f-]{36})" \}\)/.exec(readFileSync(join(root, "cloudflare.config.ts"), "utf8"))?.[1];
  const query: Query = async (sql, params) => {
    if (!databaseId) throw new Error("The sign-in database's ID was not found in cloudflare.config.ts.");
    // No shell is involved, and the values travel apart from the SQL, so an odd address can't become a command.
    const args = [join(root, "node_modules", "cf", "bin", "cf"), "d1", "raw", databaseId, "--body", JSON.stringify({ sql, params }), "--quiet"];
    if (where === "local") args.push("--local");
    const [reply] = JSON.parse(execFileSync(process.execPath, args, { cwd: root, encoding: "utf8" })) as { results: { columns: string[]; rows: unknown[][] } }[];
    // The answer comes as a list of column names and a list of rows. Put each row back together.
    return reply.results.rows.map((row) => Object.fromEntries(reply.results.columns.map((name, i) => [name, row[i]])) as Account);
  };
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(
      await verifyEmail(query, email, async (account) => {
        console.log(`Database: ${where === "live" ? "LIVE, at Cloudflare" : "local, on this computer"}`);
        console.log(`Account:  ${account.name}, created ${account.createdAt}`);
        console.log("Write or call the person at an address you already trust. Ask if THEY created this account, at that time.");
        console.log("Anyone can sign up with someone else's address, so don't rely on the name above.");
        return (await terminal.question("Have they confirmed it? Type yes to verify: ")).trim().toLowerCase() === "yes";
      }),
    );
  } catch (error) {
    console.error(error instanceof z.ZodError ? error.issues[0].message : (error as Error).message);
    process.exitCode = 1;
  } finally {
    terminal.close();
  }
}
