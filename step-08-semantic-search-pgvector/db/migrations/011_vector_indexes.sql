-- 011: an index for search by meaning, and a setting that keeps it safe for small companies.
--
-- HNSW links each embedding to similar ones, so a search hops from neighbour to neighbour instead of reading every row.
-- With a few rules Postgres ignores it, because reading them all is faster and exact. It starts to matter with thousands.
-- vector_cosine_ops must match the <=> in our queries, or the index is never used.
CREATE INDEX policy_passages_by_meaning ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_by_meaning ON products USING hnsw (description_embedding vector_cosine_ops);

-- The index holds every company's rows. It finds about 40 nearest rows first, and only then are other companies' rows
-- removed. If all 40 belong to others, a small company would get no answer at all. With strict_order the index keeps
-- looking until enough rows are left, still nearest first. This is set for the server's own login.
SELECT '[1]'::vector;  -- loads pgvector, so Postgres knows the setting below
ALTER ROLE sales_connector SET hnsw.iterative_scan = 'strict_order';
