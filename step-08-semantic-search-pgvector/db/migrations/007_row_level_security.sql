-- 007: Postgres itself now keeps each company's rows apart, even if one of our queries forgets to.
--
-- Our code writes the company's ID into a setting called app.tenant_id, for one transaction only.
-- Each policy compares a row's org_id with it. If no company is set, the comparison is never true, so
-- a query sees no rows at all. That mistake is easy to notice; showing the wrong company's rows is not.

DO $$
DECLARE
  business_table regclass;
BEGIN
  -- Every table with an org_id column, including the old spreadsheet and its steps in "staging".
  FOR business_table IN
    SELECT c.oid
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
    WHERE c.relkind = 'r' AND c.relnamespace IN ('public'::regnamespace, 'staging'::regnamespace)
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    -- A table's owner normally skips its policies. FORCE applies them to the owner too.
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    -- USING decides which rows can be seen, changed or deleted. WITH CHECK decides which rows can be saved.
    -- There is no "TO role" here, so the policy holds for every role.
    EXECUTE format(
      'CREATE POLICY one_company ON %s
         USING      (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      business_table);
  END LOOP;
END
$$;

-- TRUNCATE empties a whole table, every company's rows at once, and policies don't apply to it.
-- No role needs it: not the server's, not the owner's, and not for tables made later.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM CURRENT_USER, sales_connector;
ALTER DEFAULT PRIVILEGES REVOKE TRUNCATE ON TABLES FROM CURRENT_USER;

-- For later migrations: a new table with an org_id needs the same three statements (test/data-matrix.test.ts
-- fails without them), and a migration that changes a company's rows must first set app.tenant_id to it.
