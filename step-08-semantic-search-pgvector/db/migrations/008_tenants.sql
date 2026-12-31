-- 008: which database each company's sales data lives in (see TENANCY.md).
--
-- Only the shared database's copy of this table is used, because the server must read it before it knows which
-- database to open. A dedicated database gets the table too, empty, so that every database has the same design.
--
-- A company without a row is on the shared tier, so an ordinary new company needs nothing here.

CREATE TABLE tenants (
  org_id  text PRIMARY KEY,
  tier    text NOT NULL,
  -- The name of the Hyperdrive connection in cloudflare.config.ts. A name only, never an address or a password.
  binding text NOT NULL,
  -- A shared company can only point at the shared database, and a dedicated one never can.
  CONSTRAINT tier_matches_binding CHECK (
    (tier = 'shared' AND binding = 'HYPERDRIVE') OR (tier = 'dedicated' AND binding ~ '^HYPERDRIVE_[A-Z0-9_]+$')
  )
);

-- The same three statements as in 007, so a company can see only its own row.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON tenants
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server only reads it. A person changes it, with `npm run set-tier`.
GRANT SELECT ON tenants TO sales_connector;
