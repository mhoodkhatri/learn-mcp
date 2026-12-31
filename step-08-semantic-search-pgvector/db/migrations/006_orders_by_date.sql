-- 006: list_orders shows the newest orders first, one page at a time. With this index, Postgres can
-- jump straight to where a page starts, instead of sorting all of a company's orders for every page.
CREATE INDEX orders_by_date ON orders (org_id, order_date, order_number);
