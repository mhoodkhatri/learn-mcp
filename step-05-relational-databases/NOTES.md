# Step 05 notes: Relational Databases and Normal Forms with Neon

Live server: https://learn-mcp-step-05.m-hoodkhatri7.workers.dev/mcp
Route:
Hours: total

## What I built and how to run it

## My decisions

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

## Practice

Practice:

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
