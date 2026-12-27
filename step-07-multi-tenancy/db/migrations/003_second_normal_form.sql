-- 003: second normal form (2NF). The rule: every column depends on the whole key, not just part of it.
-- The key of sales_1nf is (org_id, order_number, product_name). What breaks the rule:
--   category                         depends on the product only
--   order_date and customer details  depend on the order only
-- The fix: a table for products, a table for orders, and order lines that point to both.

CREATE TABLE staging.products_2nf (
  org_id        text    NOT NULL,
  product_name  text    NOT NULL,
  category      text    NOT NULL,
  current_price integer NOT NULL CHECK (current_price > 0),  -- today's price in the catalog
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.orders_2nf (
  org_id         text    NOT NULL,
  order_number   integer NOT NULL,
  order_date     date    NOT NULL,
  customer_name  text    NOT NULL,
  customer_email text    NOT NULL,
  customer_city  text    NOT NULL,
  PRIMARY KEY (org_id, order_number)
);

CREATE TABLE staging.order_items_2nf (
  org_id       text    NOT NULL,
  order_number integer NOT NULL,
  product_name text    NOT NULL,
  -- The price on the day of the sale. It depends on the whole key (this product on this order), so it stays here.
  unit_price   integer NOT NULL CHECK (unit_price > 0),
  quantity     integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_number, product_name),
  -- An order line must point to an order and a product that exist, in the same company.
  FOREIGN KEY (org_id, order_number) REFERENCES staging.orders_2nf (org_id, order_number),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

-- One row per product. DISTINCT ON keeps the first row of each product, and the newest sale is sorted
-- first, so current_price is the latest price we sold it at.
INSERT INTO staging.products_2nf (org_id, product_name, category, current_price)
SELECT DISTINCT ON (org_id, product_name) org_id, product_name, category, unit_price
FROM staging.sales_1nf
ORDER BY org_id, product_name, order_date DESC, order_number DESC;

-- One row per order. DISTINCT drops the repeats. If two lines of one order disagreed about the customer,
-- two rows would remain and the primary key would stop the migration.
INSERT INTO staging.orders_2nf (org_id, order_number, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT org_id, order_number, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- The lines go in last, because they point to the two tables above.
INSERT INTO staging.order_items_2nf (org_id, order_number, product_name, unit_price, quantity)
SELECT org_id, order_number, product_name, unit_price, quantity
FROM staging.sales_1nf;
