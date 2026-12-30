# Tenancy decision record

- **Server:** `learn-mcp-step-07`, Stockroom's sales assistant
- **Date:** 2026-12-27
- **Status:** decided. Instructions 3 and 4 are built, and the retailer's database exists. No company uses it yet. Instruction 5 is built too: companies, settings, and inviting and removing members. Migration `009` has run on all four databases (shared and retailer, dev and live). Nothing is deployed yet.

## 1. What a tenant is, and the main rule

A **tenant** is one customer company. One deployment of this server serves many tenants, and none may ever see another's data.

**The main rule: the company comes only from the verified token.** A person picks their company when they connect, and that token speaks for that one company for its whole life. The company never comes from a tool's input, a header, or anything the model writes. To work in another company, the person connects again.

Two different questions are answered on every request:

- **Membership** decides which company's data a call may touch.
- **Role** (admin or member) decides what the call may do there.

Both are read from the sign-in database on every request, not from the token. So removing or demoting someone takes effect on their next call.

## 2. The three ways to keep companies apart

| | Shared tables + row-level security | A schema per company | A database (or Neon project) per company |
| --- | --- | --- | --- |
| **What it is** | One set of tables. Every row carries `org_id` | One set of tables per company, in one database | A separate database for each company |
| **What keeps companies apart** | Postgres checks every row against the current company | Which schema the connection is set to use | Which database the connection opens |
| **If a query forgets its filter** | It still sees only the current company's rows | It reads whichever schema is set | It reads whichever database is open |
| **Cost of one more company** | A few rows | A set of tables | A database, often with its own compute |
| **Migrations** | Run once | Run once per company | Run once per company |
| **Noisy neighbours** | One heavy company can slow the others | Same, because the compute is shared * | Avoided when the company has its own Neon project |
| **Backups and restore** | Restoring one company alone is hard * | Neon's instant restore can't restore one company alone | Each Neon project restores by itself |
| **Compliance** | Gets harder as companies and rules are added | Little better than shared tables * | Best: each Neon project can be in its own region |

Cells marked * are our own conclusions. The rest come from the sources in section 8.

"Compute" is the machine time that runs a database's queries. "Row-level security" (RLS) is a rule inside Postgres that hides every row that doesn't belong to the current company.

## 3. The decision

### The architecture in short: hybrid, Pool and Silo

Our project will use a hybrid multi-tenancy architecture, combining the Pool and Silo approaches. Small and medium-sized customers will share one Neon PostgreSQL database, with their data separated using an `org_id` column and Row-Level Security (RLS). This keeps infrastructure costs low and makes database management easier. Large or enterprise customers will have their own dedicated Neon PostgreSQL database, providing stronger isolation, better control, and more flexibility for their specific needs.

A central tenant router will decide which database to connect to based on the authenticated user's organization and its assigned plan. All tenant information must come from trusted server-side authentication and configuration, never from an unverified user request. Every database operation must enforce tenant boundaries to prevent one organization from accessing another organization's data. Database migrations must also be applied to the shared database and all dedicated customer databases so that they remain compatible.

This hybrid approach gives smaller customers an affordable shared environment while allowing larger customers to benefit from dedicated infrastructure.

- **Pool:** many companies share one database, and RLS keeps their rows apart. This is the `shared` tier, the default.
- **Silo:** one company has a database of its own. This is the `dedicated` tier, for enterprise companies by contract.

### What is built, and what is planned

| Part of the architecture | Status |
| --- | --- |
| Shared database with `org_id` and RLS | Built in step 06 |
| Company from the verified token, membership and role checked on every request | Built (`src/tenant.ts`) |
| Tier (the company's plan) in the tenant context, from server-side configuration | Built: read from the `tenants` table on every request |
| Tenant router: picks the database from the company in the token and its tier | Built (`connectionStringFor` in `src/db.ts`) |
| Dedicated database for an enterprise company | Built: Neon project `learn-mcp-retailer`, reached through its own Hyperdrive config. No company is on this tier yet |
| Migrations applied to the shared and every dedicated database | Built: `npm run migrate:all` (dev) and `npm run migrate:all:step` (live) |
| Tenant boundaries on every business query, in Neon | Built with RLS, in the shared database and in any dedicated one |
| Tenant boundaries in the sign-in database (D1) | Built as a `WHERE` on the company, because D1 has no RLS |
| Proof, with cross-tenant tests on both tiers | Built: `test/tenancy/` (results in section 7), and `test/router.test.ts` for the router |

### Why this choice

**Shared tier, the default: shared tables with RLS.** It is the cheapest, a migration runs once, and Postgres itself blocks a query that forgets its filter.

**Enterprise tier, by contract: a dedicated Neon database.** For now this is one customer, the large retailer.

**No schema per company.** It has the per-company migrations of separate databases without their separate compute and restore, and Neon doesn't generally recommend it for SaaS products.

Neon's own guide prefers one project per customer for everyone. We don't follow that for small distributors, because every company would add another database to migrate and another Hyperdrive config, and Cloudflare's free plan allows 10 configs per account.

### What moves a company to the enterprise tier

A reason we can write down:

- a contract that requires its own database, or its data in one region
- a size or workload that we have measured slowing the others
- its own backup or restore schedule

"To be safe" is not enough, because RLS already keeps the rows apart.

### How the router works

1. `resolveTenant` reads the company from the verified token and checks membership.
2. It looks the company up in the `tenants` table (`org_id`, `tier`, `binding`), always in the shared database, because the server must read it before it knows which database to open. It isn't in D1, which holds only sign-in data.
3. `forTenant` opens the database that `binding` names, and sets the company for one transaction.

It never guesses:

- **No row** means `shared`, so an ordinary new company needs no setup.
- **The lookup fails:** the request is refused with 503. It is never treated as shared.
- **The connection is missing, or doesn't fit the tier:** the call fails. It never falls back to the shared database.

The server's login can only read `tenants`. A person changes it with `npm run set-tier`, which refuses a company that already has data or a tier, and a database that another company uses.

## 4. Where the dedicated database lives

**Decision: a separate Neon project,** `learn-mcp-retailer`, created in instruction 4. Like the shared project, it has a branch `step-07` (live) and a branch `step-07-dev`.

| | Separate Neon project (chosen) | A second database on the `step-07` branch |
| --- | --- | --- |
| Compute | Its own | Shared with every other company |
| Restore | Its own | Shared, because a branch restores as a whole |
| Database logins | Its own | Shared, because roles belong to the branch |
| Region | Can be chosen | Same as the shared database |
| Neon free plan | Fits (100 projects) | Fits |

A new branch in the current project is not possible: it already has 10, the free plan's limit.

The dedicated database gets **the same numbered migrations**, so it also has `org_id` and RLS. That keeps one version of the code, and RLS stays as a second wall if the router ever opens the wrong database.

## 5. Every place that touches company data

**Built in instruction 3:** `resolveTenant` (`src/tenant.ts`) resolves `{ orgId, userId, role, tier }` once per request, plus a `requestId` for the logs. The user and company come from the verified token, and membership and role from D1. Everything below receives that context.

| Place | How it gets the company | Status or plan |
| --- | --- | --- |
| `answer_business_question`, `get_sales_summary`, `list_orders`, `describe_schema`, `compare_designs` (`src/index.ts`) | `tenant.orgId`, inside a read-only `forTenant` transaction | Built |
| `create_order` (`src/index.ts`, `src/create-order.ts`) | Same, in a read-write transaction | Built |
| `forTenant` (`src/db.ts`) | Takes the whole tenant context. The router picks the database, then `app.tenant_id` is set for one transaction | Built. No tool uses the tier |
| `list_company_members` (`src/index.ts`, `src/members.ts`) | `tenant.orgId` in a `WHERE`, after an admin check | Built. Attacked in `test/tenancy/tools.test.ts` |
| Membership and role check (`src/auth.ts`) | User and company from the token | Built. Called only by the tenant module |
| `list_orders` cursor (`src/orders.ts`) | Holds a date and an order number, no company. It can't open another company's orders | No change |
| Logs (`src/index.ts`, `src/db.ts`) | `logProblem` writes the company, user and request ID | Built. Never rows, inputs, tokens or connection strings |
| `get_company_settings`, `update_company_settings` (`src/settings.ts`) | `tenant.orgId`, inside a `forTenant` transaction in the company's own database. Changing needs the admin role | Built |
| KV (`SETTINGS_CACHE`) | A copy of the settings under `org:<orgId>:settings`, a key built only by `tenantKey()` | Built |
| `list_my_companies` (`src/members.ts`) | The user from the token, in a `WHERE`. It shows names and roles, never IDs | Built. It can't switch company |
| `invite_member`, `remove_member` (`src/invitations.ts`) | `tenant.orgId`, after an admin check. The input is an email address, never an ID | Built |
| `/invitations` page (`src/pages.ts`) and Better Auth's accept endpoint | The invitation itself, for the signed-in user's own verified address | Built. Joining a company doesn't change any token: the person connects again |
| Resources and prompts | None in this server | Any added later get the same tenant context |
| Durable Objects, queues, Workflows, tasks, events | Not used yet | Names from `tenantObjectName()`, and a `TenantEnvelope` (`orgId`, `userId`, `requestId`) that is checked again when the work runs. The helper and the type are built |

## 6. What RLS does not protect

- **Our own code choosing the wrong company.** RLS trusts `app.tenant_id` completely. So the company is set in one place only, `forTenant`, and always from the verified context.
- **The sign-in database.** D1 has no RLS. Only the `WHERE` line keeps member lists apart, so those queries need their own cross-tenant tests.
- **KV, logs and messages.** They are outside Postgres. The company must be in every key, log line and message.
- **Roles that skip the policies.** Neon's owner role does, so the server never has its connection string. It logs in as `sales_connector`, which can't skip them.
- **What an error reveals.** "Not found" must read the same whether a record belongs to another company or doesn't exist.

## 7. Known limits

- **Hyperdrive configs.** The free plan allows 10 per account. This step will use two (shared and dedicated), and later steps may each need two more, so old ones must be deleted after grading.
- **Neon's free plan.** It restores only the last 6 hours, and has no compliance certifications. A real enterprise contract would need a paid plan.
- **More databases, more work.** Every migration must run on every tenant database. `npm run migrate:all` tries each one, lists any that failed, and notices a company whose database has no owner string in its file. After a failure, the databases can differ until it is run again.
- **No data is moved.** A company must be made dedicated before it has data. Moving one that already has sales, in either direction, would be a separate job.
- **One more trip to the database.** Looking up the tier adds a short query to every request, and the shared database must be up for dedicated companies too.
- **Sample data.** The first migration loads the demo company's sample sales, so a dedicated database holds those rows as well. RLS hides them. A real client's database should not have them.
- **Cached settings can be old.** KV can take a minute or more to show a change in other places, and a copy lives for up to 5 minutes if it can't be deleted. That is fine for settings. Roles and memberships are never cached.
- **Settings are only stored.** The sales tools still report rupees, whatever the currency setting says.
- **Invitations: the server sends no email.** Nobody gets a message, and nobody can prove their address by clicking a link. See the next heading for what we do instead.
- **Roles and leaving.** No tool changes a member's role or lets someone leave. An admin removes the person and invites them again. No tool cancels an invitation either: a wrong one ends after 48 hours, and nobody can accept it unless their address was verified by hand.

### Invitations and the check by hand

An invitation is accepted only when all of these are true: the person is signed in, their address is the invited one, **their address is verified**, the invitation is open and less than 48 hours old, the person who sent it is still an admin, and the person isn't a member already. Better Auth doesn't ask for a verified address by default, so `src/auth.ts` turns that on.

Anyone can sign up with someone else's address. So before verifying one, a person at Stockroom must:

1. Contact the invited person in a way they already trust, such as a known phone number.
2. Ask whether **they** created the account, and when. If they didn't, stop: somebody else holds that account and its password.
3. Run `npm run verify-email -- live <email>`, compare the date it shows, and type `yes`.

This check by hand stands in for real email verification while we build. It is slow, and it depends on the person doing it. Sending real confirmation emails would replace it, and needs a domain of our own.

Better Auth's own addresses for inviting, removing, leaving and changing a role are switched off. They check for the last admin and then delete in two steps, so two admins acting at the same moment could leave a company with none. `remove_member` does both in one SQL statement. That is why it doesn't use Better Auth's adapter, as `invite_member` does: the adapter can't check and delete in one step.

### Tests

The isolation tests are in `test/tenancy/`. They use three companies with marked data: one in the shared database, one with its own database, and a third with rows in both.

Results on 28 December 2026, on the test databases, with the step's code as in commit `50d911b`:

| Test file | Result |
| --- | --- |
| `test/tenancy/tools.test.ts`: all 12 tools, both directions | 4 of 4 passed |
| `test/tenancy/other-doors.test.ts`: guessed bookmarks, queries with no `WHERE`, the settings cache, connecting to a company the user isn't in, a removed person | 11 of 11 passed |
| `test/data-matrix.test.ts` | 4 of 4 passed |
| `test/auth.test.ts` and `test/invitations.test.ts` | 26 of 26 passed |
| The full `npm test` in one go (29 December 2026) | 169 of 169 passed, in 28 minutes |
| The same tests after two small text changes (29 and 30 December 2026) | All 169 passed, but in several runs, because the Wi-Fi kept dropping |
| The local server (`npm run dev`), 30 December 2026: two companies, one in each database, plus one member who joined and was removed | Passed: nothing crossed |
| The deployed server, in Claude, ChatGPT and the MCP Inspector, 29 and 30 December 2026 | One company only: requests for another company's data showed nothing |
| The deployed server with two companies | Not run yet |

The full run needed a change to the `test` line in `package.json`. Four test files each need the retailer's database, and only one company may own it, so they now run one after another, each with new databases. Two earlier full runs, on 28 December, did not pass: in the first those files got in each other's way and some connections were cut, and in the second the connection to Neon was lost.

A test is only useful if it fails when the protection is gone. So on the same day ten bugs were planted, in memory only, to see if the tests notice:

- **Nine were noticed:** a new tool with no attack, a new resource, a member list without its company filter, a router that always picks the shared database, one cache key for everybody, a membership check missing at each of three places (choosing a company, pressing Allow, renewing a token), and a removed person let in with an old token.
- **One was not:** `list_orders` without its `WHERE org_id` line. Its answers stayed correct, because row-level security still hid the other companies' rows. That is the second wall working, but it also means these tests can't tell us if that line goes missing.
- **Not tried:** switching row-level security off. Instead, the tests with no `WHERE` first check, as the owner who skips the policies, that rows of several companies really are in every table.

**Not built:** single sign-on (instruction 6) is optional and was skipped, so nothing here covers it.

## 8. Sources

- [Neon: multitenancy](https://neon.com/docs/guides/multitenancy) and [Neon plans](https://neon.com/docs/introduction/plans)
- [Cloudflare: Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/)
- The AI Agent Factory: [18.10 Which company is this request for?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12 What can still leak after the token is checked?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [19.7 Shared tables, or a database per company?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/) and [19.10 What can still leak when the rows are safe?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/)
