# Step 06 notes: Production Data Tools on Neon

Live server: https://learn-mcp-step-06.m-hoodkhatri7.workers.dev/mcp (goes live in instruction 7)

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
