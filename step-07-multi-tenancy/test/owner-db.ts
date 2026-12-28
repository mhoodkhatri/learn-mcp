import { Client } from "pg";
import { env } from "cloudflare:workers";
import "../src/db.ts"; // for its number and date settings, so both kinds of connection return the same values

const connect = async <T>(connectionString: string, work: (db: Client) => Promise<T>): Promise<T> => {
  const db = new Client({ connectionString });
  db.on("error", (error) => console.error("Test connection dropped:", error.message));
  try {
    await db.connect();
    return await work(db);
  } finally {
    await db.end();
  }
};

/** Works as the owner, to prepare data and look at everything. Tests only: the server has no such string. */
export const asOwner = <T>(work: (db: Client) => Promise<T>) => connect(env.TEST_OWNER_URL, work);

/** The same, in the test database that plays the retailer's own. */
export const asRetailerOwner = <T>(work: (db: Client) => Promise<T>) => connect(env.TEST_RETAILER_OWNER_URL, work);

/** Works as the server's own role, but without the READ ONLY transaction, to see what the role alone may do. */
export const asConnector = <T>(work: (db: Client) => Promise<T>) => connect(env.HYPERDRIVE.connectionString, work);
