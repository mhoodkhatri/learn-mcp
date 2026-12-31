-- 009: each company's own settings. They live in the company's own database, so a dedicated company's stay in its own.
--
-- A company without a row has never changed anything, and gets the defaults in src/settings.ts.

CREATE TABLE company_settings (
  org_id                  text PRIMARY KEY,
  currency                text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month integer NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         integer CHECK (sales_threshold > 0)  -- whole units, like the prices; empty means none
);

-- The same three statements as in 007, so a company can see and change only its own row.
ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON company_settings
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- No DELETE: a company changes its settings, and never removes them.
GRANT SELECT, INSERT, UPDATE ON company_settings TO sales_connector;
