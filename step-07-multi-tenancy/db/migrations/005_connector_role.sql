-- 005: the role the server logs in as. Until now it used the owner role, which can do anything.
--
-- NOBYPASSRLS matters most: a role with BYPASSRLS skips every row-level security policy.
-- That is why this role is made here, with SQL. Neon gives BYPASSRLS to roles made in its console.

DO $$
BEGIN
  -- Roles belong to the whole branch, not to one database, so this one may already exist.
  -- The tests, for example, make many databases on one branch.
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'sales_connector') THEN
    -- Neon can only reset a password that already exists, so we start with a random one that is
    -- never shown or saved anywhere. "Reset password" in the Neon console then makes the real one.
    EXECUTE format(
      'CREATE ROLE sales_connector LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD %L',
      'Aa1!' || gen_random_uuid() || gen_random_uuid()
    );
  END IF;
END
$$;

-- A new role can read nothing until we allow it. These are the only things the server may do.
GRANT USAGE ON SCHEMA public, staging TO sales_connector;

GRANT SELECT ON customers, categories, products, orders, order_items TO sales_connector;
GRANT SELECT ON staging.flat_sales TO sales_connector;  -- for compare_designs

-- For create_order. No UPDATE, DELETE or TRUNCATE: no tool changes or removes a saved order.
GRANT INSERT ON orders, order_items TO sales_connector;
