import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant, logProblem } from "./db.ts";
import { tenantKey, type TenantContext } from "./tenant.ts";

export const settingsSchema = z.object({
  currency: z.enum(["PKR", "USD", "EUR", "GBP", "AED", "SAR"]).describe("The company's currency, as a three-letter code"),
  fiscal_year_start_month: z.number().int().min(1).max(12).describe("The month the company's financial year starts in: 1 is January, 7 is July"),
  sales_threshold: z.number().int().min(1).max(1_000_000_000).nullable().describe("A sales amount the company wants to watch for, in whole units of its currency. null means none"),
});
export type Settings = z.infer<typeof settingsSchema>;

// What a company has until its admin changes something.
export const DEFAULT_SETTINGS: Settings = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: null };

// A change deletes the cached copy. If that ever fails, or another request saves an old copy at the same moment,
// the old settings disappear by themselves after this many seconds.
const CACHE_SECONDS = 300;

const COLUMNS = "currency, fiscal_year_start_month, sales_threshold";

/** Reads the company's settings: from the cache if they are there, otherwise from its own database. */
export async function getSettings(tenant: TenantContext): Promise<Settings> {
  const key = tenantKey(tenant, "settings");
  try {
    // Checked like any input: a copy saved by an older version of this code may have another shape.
    const cached = settingsSchema.safeParse(await env.SETTINGS_CACHE.get(key, "json"));
    if (cached.success) return cached.data;
  } catch (error) {
    // The cache only makes things faster, so without it we simply ask the database.
    logProblem(tenant, "Reading the settings cache failed", error);
  }

  const { rows } = await forTenant(tenant, (db) => db.query<Settings>(`SELECT ${COLUMNS} FROM company_settings WHERE org_id = $1`, [tenant.orgId]));
  const settings = rows[0] ?? DEFAULT_SETTINGS;
  try {
    await env.SETTINGS_CACHE.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  } catch (error) {
    logProblem(tenant, "Saving the settings cache failed", error);
  }
  return settings;
}

/**
 * Changes only the settings that are given, and keeps the rest. The caller must check for the admin role first.
 * cacheCleared is false if the old copy could not be deleted, so some answers may be old for a few minutes.
 */
export async function updateSettings(tenant: TenantContext, change: Partial<Settings>): Promise<{ settings: Settings; cacheCleared: boolean }> {
  const first = { ...DEFAULT_SETTINGS, ...change };
  // One statement does both jobs: the first change adds the row, and later ones update it. So two admins
  // who change different settings at the same moment don't undo each other's work.
  // For the threshold, null is a real value ("none"), so $5 says whether it was given at all.
  const { rows } = await forTenant(
    tenant,
    (db) =>
      db.query<Settings>(
        `INSERT INTO company_settings AS s (org_id, ${COLUMNS}) VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id) DO UPDATE SET
           currency                = coalesce($6, s.currency),
           fiscal_year_start_month = coalesce($7, s.fiscal_year_start_month),
           sales_threshold         = CASE WHEN $5 THEN excluded.sales_threshold ELSE s.sales_threshold END
         RETURNING ${COLUMNS}`,
        [tenant.orgId, first.currency, first.fiscal_year_start_month, first.sales_threshold, change.sales_threshold !== undefined, change.currency ?? null, change.fiscal_year_start_month ?? null],
      ),
    "READ WRITE",
  );

  // Only after the change is saved. Before that, another request could put the old settings back in the cache.
  try {
    await env.SETTINGS_CACHE.delete(tenantKey(tenant, "settings"));
    return { settings: rows[0], cacheCleared: true };
  } catch (error) {
    logProblem(tenant, "Clearing the settings cache failed", error);
    return { settings: rows[0], cacheCleared: false };
  }
}
