// The names of our database connections, as cloudflare.config.ts calls them. The scripts use this file too.

/** The database that all shared-tier companies are in. */
export const SHARED_BINDING = "HYPERDRIVE";

/** One for each dedicated-tier company. To add a company, add its name here and in cloudflare.config.ts. */
export const DEDICATED_BINDINGS: readonly string[] = ["HYPERDRIVE_RETAILER"];
