-- 010: company policies, one row per rule, and an embedding for each rule and each product description.
--
-- An embedding is a list of 1,024 numbers that a model makes from a text. Texts with similar meaning get similar lists.
-- pgvector is the Postgres extension that stores these lists ("vector") and measures how far apart two of them are (<=>).

CREATE EXTENSION IF NOT EXISTS vector;

-- One row per document, such as a company's discount policy.
CREATE TABLE policy_documents (
  org_id      text NOT NULL,
  document_id text NOT NULL CHECK (document_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),  -- a short name, such as 'credit-terms'
  title       text NOT NULL CHECK (title <> ''),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule. The document and the line are what an answer cites.
-- The company and the embedding are in the same row, so a search can go straight to one company's rules.
CREATE TABLE policy_passages (
  org_id          text    NOT NULL,
  document_id     text    NOT NULL,
  line            integer NOT NULL CHECK (line > 0),
  content         text    NOT NULL CHECK (content <> ''),
  -- 1,024 must match the model. Postgres refuses a list of any other length.
  embedding       vector(1024) NOT NULL,
  -- Lists from two different models can't be compared, so each row says which model made its list.
  embedding_model text    NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  -- The company is part of the link, so a rule can only belong to a document of its own company.
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id)
);

-- The same three statements as in 007, once for each new table.
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON policy_documents
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON policy_passages
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- For the search, and for add_policy_document, which updates the document's row and replaces its rules.
GRANT SELECT, INSERT, UPDATE ON policy_documents TO sales_connector;
GRANT SELECT, INSERT, DELETE ON policy_passages  TO sales_connector;

-- Products are found by their description. All three columns may be empty: a product may have no description yet,
-- and `npm run embed` fills in the last two. The server may read them, because it may already read products.
ALTER TABLE products
  ADD COLUMN description           text CHECK (description <> ''),
  ADD COLUMN description_embedding vector(1024),
  ADD COLUMN description_model     text,
  ADD CONSTRAINT embedding_has_text_and_model CHECK (
    (description_embedding IS NULL AND description_model IS NULL)
    OR (description IS NOT NULL AND description_embedding IS NOT NULL AND description_model IS NOT NULL)
  );

-- Row-level security applies here too, so first say whose rows we are changing. "true" means: for this transaction only.
SELECT set_config('app.tenant_id', 'org_demo', true);

UPDATE products p SET description = d.description
FROM (VALUES
  ('Basmati Rice 5kg',        'Long-grain aromatic rice for biryani, pulao and everyday family meals.'),
  ('Black Tea 950g',          'Strong loose black tea leaves for making milky chai.'),
  ('Butter Biscuits 12 pack', 'Sweet, crunchy butter cookies to serve with tea.'),
  ('Dish Soap 1L',            'Liquid soap that cuts grease on plates, pots and pans.'),
  ('Green Tea 100 bags',      'Light green tea in single-cup bags, drunk without milk.'),
  ('Hand Wash 500ml',         'Gentle liquid soap in a pump bottle for cleaning hands.'),
  ('Laundry Detergent 2kg',   'Washing powder that removes stains from clothes and bedsheets.'),
  ('Mango Juice 1L',          'Sweet mango fruit drink in a carton, best served cold.'),
  ('Mineral Water 1.5L',      'Bottled drinking water without sugar or flavour.'),
  ('Potato Chips 150g',       'Salty, crispy fried potato snack in a bag.'),
  ('Red Lentils 1kg',         'Dried masoor daal that cooks quickly into a protein-rich soup or curry.'),
  ('Sunflower Oil 1L',        'Light vegetable oil for frying and everyday cooking.'),
  ('Wheat Flour 10kg',        'Whole wheat atta for making roti, chapati and paratha.'),
  ('White Sugar 1kg',         'Fine white sugar for sweetening tea, desserts and baking.')
) AS d (name, description)
WHERE p.org_id = 'org_demo' AND p.name = d.name;
