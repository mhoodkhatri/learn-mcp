-- 002: first normal form (1NF). The rule: one value in each cell.
-- What breaks it: product_name, category, unit_price and quantity, where some cells hold a list like '20; 3'.
-- The fix: one row per product on an order. Price and quantity can now be real numbers.

CREATE TABLE staging.sales_1nf (
  org_id         text    NOT NULL,
  order_number   integer NOT NULL,
  product_name   text    NOT NULL,
  category       text    NOT NULL,
  unit_price     integer NOT NULL CHECK (unit_price > 0),  -- whole rupees
  quantity       integer NOT NULL CHECK (quantity > 0),
  order_date     date    NOT NULL,
  customer_name  text    NOT NULL,
  customer_email text    NOT NULL,
  customer_city  text    NOT NULL,
  -- A product appears once on an order, so these three together identify a row.
  PRIMARY KEY (org_id, order_number, product_name)
);

INSERT INTO staging.sales_1nf
  (org_id, order_number, product_name, category, unit_price, quantity, order_date, customer_name, customer_email, customer_city)
SELECT
  sheet.org_id, sheet.order_number,
  item.product_name, item.category, item.unit_price::integer, item.quantity::integer,
  sheet.order_date, sheet.customer_name, sheet.customer_email, sheet.customer_city
FROM staging.flat_sales AS sheet
-- string_to_array cuts 'a; b' into a list, and unnest turns the lists into rows, side by side:
-- the first product with the first price, the second product with the second price.
-- If a cell had a missing value, it would become NULL and NOT NULL above would stop the migration.
CROSS JOIN LATERAL unnest(
  string_to_array(sheet.product_name, '; '),
  string_to_array(sheet.category, '; '),
  string_to_array(sheet.unit_price, '; '),
  string_to_array(sheet.quantity, '; ')
) AS item(product_name, category, unit_price, quantity);
