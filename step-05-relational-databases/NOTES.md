# Step 05 notes: Relational Databases and Normal Forms with Neon

Live server: https://learn-mcp-step-05.m-hoodkhatri7.workers.dev/mcp
Route: On my own (also learning in FDE-102 with Sir Junaid Shaukat)
Hours: total 12 (about 6 understanding the concepts with the help of AI, and about 6 building and testing)

## What I built and how to run it

In step 04 my server could sign people in, but it only held simple notes. In this step it got a real business database on Neon Postgres, and the notes tools were replaced by sales tools:

- **A clean sales database.** I started from one messy spreadsheet table and split it into five tables, one normal form at a time.
- `describe_schema` tells the model which tables, columns and keys exist.
- `answer_business_question` answers one of ten fixed questions, such as best customers or monthly revenue. The model picks a question; it can never send its own SQL.
- `compare_designs` asks the old spreadsheet and the new tables the same question and shows where the spreadsheet goes wrong.
- **Sign-in stays in D1.** Every sales query is limited to the company in the verified token.

To run it, from inside the step folder:

```powershell
npm install
npm run migrate
npm run dev
npm test
```

`npm run migrate` builds the tables on my `step-05-dev` branch, and `npm run migrate:step` does the same on the live `step-05` branch. A new company starts empty, so `npm run seed -- <company id>` copies the sample sales into it (`seed:step` for the live branch).

`npm test` runs 51 tests and needs an internet connection, because it uses a real Neon branch. Secrets live in `.dev.vars`, `.dev.vars.production` and `.dev.vars.neon-test`, all git-ignored.

## My decisions

- **Three Neon branches.** `step-05` is for the live server, `step-05-dev` is for my experiments, and `step-05-test` is for the tests. A mistake while practising can't break the live data.
- **The notes code was removed from step 05.** It still exists in step 04. The step replaces notes with sales, so keeping both would only confuse the model.
- **Categories got their own table,** although 3NF doesn't strictly need it, so each category name is spelled in one place.
- **I left out a total in `answer_business_question`.** See "What I noticed" below.

## The walkthrough: from one messy table to 3NF

The spreadsheet `staging.flat_sales` has 269 rows for 120 orders. Every row repeats the customer's name, email and city, and the product's name, category and price. Each cleanup step is its own migration in `db/migrations/`.

### 1NF: one value in each cell (`002_first_normal_form.sql`)

- **What broke it:** `product_name`, `category`, `unit_price` and `quantity`. In 4 rows these cells held a list, such as `Laundry Detergent 2kg; Hand Wash 500ml` with quantities `20; 3`.
- **The fix:** one row per product on an order. The 4 crowded rows became 8, so 269 rows became 273. Price and quantity became real numbers.
- **The key now:** company + order number + product name.

### 2NF: every column depends on the whole key (`003_second_normal_form.sql`)

- **What broke it:** `category` depends only on the product. `order_date` and the customer's details depend only on the order. "Basmati Rice is in Groceries" was written 27 times.
- **The fix:** three tables: products (14 rows), orders (120 rows) and order lines (273 rows). An order line keeps only the facts that need both the order and the product: the quantity and the price paid.

### 3NF: no column depends on another column that isn't the key (`004_third_normal_form.sql`)

- **What broke it:** the customer's name and city depend on the customer, not on the order. That is how Karachi Foods had two cities: Karachi on 10 orders and Lahore on 3.
- **The fix:** a `customers` table (12 rows), and each order points to its customer. Karachi Foods got the city on its latest order, Lahore.
- **Also:** `categories` (5 rows) got its own table. 3NF doesn't strictly need it, but each category's name is now spelled in one place.

### The copy we keep on purpose

`order_items.unit_price` is the price on the day of the sale, and `products.current_price` is today's price. Sunflower Oil went from Rs 620 to Rs 700. Old orders must keep saying 620, so the order line keeps its own copy.

### Nothing was lost

The five final tables still hold 273 order lines worth Rs 2,375,290. Both numbers were worked out separately from the spreadsheet file, and the tests check them.

## The ER diagram

Each box is a table. The company (`org_id`) is part of every key and every link, so a row can't point at another company's row.

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "is sold in"
    categories ||--o{ products : groups

    customers {
        text org_id PK
        integer customer_id PK
        text name
        text email "unique in a company"
        text city
    }
    categories {
        text org_id PK
        integer category_id PK
        text name "unique in a company"
    }
    products {
        text org_id PK, FK
        integer product_id PK
        integer category_id FK
        text name "unique in a company"
        integer current_price "today's price"
    }
    orders {
        text org_id PK, FK
        integer order_id PK
        integer order_number "unique in a company"
        integer customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        integer order_id PK, FK
        integer product_id PK, FK
        integer quantity
        integer unit_price "price on the day of the sale"
    }
```

## Testing in Claude and ChatGPT

I asked both apps the same five questions: how the database is organised, who bought the most last month, the best selling products, which customers stopped buying, and why the old spreadsheet showed two cities for Karachi Foods. Both found the same facts.

- `claude.png` and `chatgpt.png` each show part of the schema explanation and a business answer.
- `claude-1` to `claude-5` and `chatgpt-1` to `chatgpt-5` show the five questions, one each.

**What I noticed:** when ChatGPT listed the customers who stopped buying, the list was right, but it tried to add up their revenue itself and showed "PKR 677,?". The real sum is Rs 678,005. My tool sends the rows without a total. The step doesn't ask for one, so I left it, but a better version would do the sum on the server.

## Practice

Practice:

## Reflection

- What I learned: Why one big spreadsheet table causes wrong answers, and how to fix it by keeping each fact in one place. I saw it in my own data: Karachi Foods had two cities because its city was typed again on every row. I also learned that a migration is a numbered file that changes the database step by step, and that every row carries its company's ID, so one company never sees another company's sales.
- What was hard, and how I got past it: 1NF, 2NF and 3NF, migrations and Neon branches were all completely new to me. I spent about 6 hours understanding them with AI, one idea at a time, and looked at the real rows in my own tables. The tests also kept failing at random with "Connection terminated". The cause was my internet connection dropping the link to the database, not my code: after I changed my connection, the tests passed every time.
- What I will learn next on my own: I will go deeper into normalization, and learn more about TypeScript and how to write tests.
