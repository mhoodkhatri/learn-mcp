import { Client } from "pg";
import { env } from "cloudflare:workers";
import { wasCutOff } from "./was-cut-off.ts";
import "../src/db.ts"; // for its number and date settings, so both kinds of connection return the same values

/** Logs in, and tries up to 3 times if the connection is cut or too slow. The work itself is never repeated. */
const logIn = async (connectionString: string, triesLeft = 2): Promise<Client> => {
  const db = new Client({ connectionString, connectionTimeoutMillis: 20_000 });
  db.on("error", (error) => console.error("Test connection dropped:", error.message));
  try {
    await db.connect();
    return db;
  } catch (error) {
    if (triesLeft === 0 || !wasCutOff(error)) throw error;
    return logIn(connectionString, triesLeft - 1);
  }
};

const connect = async <T>(connectionString: string, work: (db: Client) => Promise<T>): Promise<T> => {
  const db = await logIn(connectionString);
  try {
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
