import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";

// TEST_MIGRATIONS exists only in tests (see vitest.config.ts), so we tell TypeScript about it here.
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

// Create Better Auth's tables in the test copy of the sign-in database. Already-applied
// migrations are skipped, so running this before every test file is safe.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
