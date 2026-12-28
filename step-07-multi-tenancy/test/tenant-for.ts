import type { TenantContext } from "../src/tenant.ts";

/** A made-up tenant context, for tests that call the database helper directly instead of going through /mcp. */
export const tenantFor = (orgId: string, userId = "test-user"): TenantContext => ({ orgId, userId, role: "member", tier: "shared", binding: "HYPERDRIVE", requestId: "test-request" });
