# Step 06 notes: Production Data Tools on Neon

Live server: https://learn-mcp-step-06.m-hoodkhatri7.workers.dev/mcp
Route: TODO
Hours: TODO

## What I built and how to run it

TODO (in my own words)

To run it, from inside the step folder:

```powershell
npm install
npm run migrate
npm run dev
npm test
```

`npm run migrate` and `npm run seed -- <company id>` work on my `step-06-dev` branch. `npm run migrate:step` and `npm run seed:step -- <company id>` do the same on the live `step-06` branch.

## My decisions

TODO (in my own words)

## Which check catches which planted bug

I planted three bugs, one at a time, ran the checks, and removed each bug again.

| Planted bug | Data matrix (`test/data-matrix.test.ts`) | Query check (`test/query-check.test.ts`) |
| --- | --- | --- |
| 1. A policy with `WITH CHECK (true)`, so any company's rows can be saved | **Caught.** The policy didn't match the rule, and saving a row as another company was no longer refused by the policy | Missed. The queries themselves were fine |
| 2. A query outside `forTenant`, on its own connection with no company set | **Caught.** The query saw no rows, so Bilal's totals came back as 0 | **Caught** by its search of the code: only `db.ts` may open a connection |
| 3. A query with no `org_id` in its `WHERE` | Missed. Row-level security still hid the other company's rows, so every answer looked right | **Caught.** Run by a role that skips the policies, the query mixed in other companies' dates |

Why both checks are needed: the policy and the `org_id` filter are two locks on the same door. While one lock works, the door stays shut, so trying the door can't tell you the other lock is broken. The query check takes the policy away and tests the filter alone.

Bug 3 matters even though nothing leaked. If the policy were ever removed or skipped, the filter would be the only lock left.

## Things to know

- Neon's owner role, `neondb_owner`, has `BYPASSRLS`, so even `FORCE ROW LEVEL SECURITY` doesn't hold it. The server never logs in with it, and the data matrix uses a temporary role that can't skip the policies.
- The comment in `db/migrations/005_connector_role.sql` says the first password is "never shown or saved anywhere". That isn't quite right, because Neon can show a role's password in its console. A migration can't be edited after it has run, so the correction is here.
- Logs about a failed query hold only the Postgres error code, because Postgres's messages can quote values from a row.

## Testing in Claude and ChatGPT

- `claude.png` and `chatgpt.png` show paging through orders.
- `claude-create-order.png` and `chatgpt-create-order.png` show a new order: 1121 from Claude and 1122 from ChatGPT.
- The numbered files show the other prompts: `claude-1`, `claude-3` and `claude-4` are normal questions, `claude-6` to `claude-12` are the edge cases, and `chatgpt-1` and `chatgpt-3` are the same questions in ChatGPT.
- In Claude, seven edge cases saved nothing: a misspelled customer, quantity 0, a future date, a made-up price, another company's orders, deleting an order and raw SQL.

## How I know the requests go through Hyperdrive

- After the test calls, Neon's list of open connections (`pg_stat_activity`) showed `sales_connector` connected as **Cloudflare Hyperdrive**, last used at 13:07 UTC on 25 December 2026, when order 1122 was created.
- The Worker has no other way to Neon: its config holds only the `HYPERDRIVE` binding, and no connection string.

## Practice

Practice: TODO

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
