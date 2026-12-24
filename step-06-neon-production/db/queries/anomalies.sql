-- Three problems with the flat table. Try them in Neon's SQL Editor with the step-06-dev branch selected.
-- Run each numbered block as a whole: it ends in ROLLBACK, which undoes its changes, so nothing is kept.

-- 0. The problem already in the data: one customer, two cities.
SELECT customer_name, customer_city, count(*) AS sheet_rows, max(order_date) AS last_seen
FROM staging.flat_sales
WHERE org_id = 'org_demo' AND customer_name = 'Karachi Foods'
GROUP BY customer_name, customer_city
ORDER BY last_seen;

-- 1. Update anomaly: City Mart moves to Lahore, but the change reaches only its rows from September on.
BEGIN;
UPDATE staging.flat_sales
SET customer_city = 'Lahore'
WHERE org_id = 'org_demo' AND customer_name = 'City Mart' AND order_date >= '2026-09-01';

SELECT customer_city, count(*) AS sheet_rows
FROM staging.flat_sales
WHERE org_id = 'org_demo' AND customer_name = 'City Mart'
GROUP BY customer_city;
ROLLBACK;

-- 2. Insert anomaly: a new product that nobody has bought yet has nowhere to go.
-- This INSERT fails: the row needs an order number, a date and a customer, and there are none.
BEGIN;
INSERT INTO staging.flat_sales (org_id, sheet_row, product_name, category, unit_price, quantity)
VALUES ('org_demo', 9999, 'Almond Milk 1L', 'Beverages', '890', '0');
ROLLBACK;

-- 3. Delete anomaly: Zam Zam Kiryana ordered once. Delete that order and the customer is gone too.
BEGIN;
DELETE FROM staging.flat_sales
WHERE org_id = 'org_demo' AND order_number = 1041;

SELECT count(*) AS rows_that_know_zam_zam
FROM staging.flat_sales
WHERE org_id = 'org_demo' AND customer_email = 'zamzam@zamzamkiryana.example.com';
ROLLBACK;
