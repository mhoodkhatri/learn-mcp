# Step 07 notes: Multi-Tenant MCP Servers and Databases

Live server: https://learn-mcp-step-07.m-hoodkhatri7.workers.dev/mcp
Route: On my own (also learning in FDE-102 with Sir Junaid Shaukat)
Hours: total about 14 (about 2 in the lecture, about 6 understanding the concepts, and about 6 building and testing)

## What I built and how to run it

In step 06 all companies shared one database. In step 07 my server became ready for different kinds of companies. Every request gets a "tenant badge" made from the verified sign-in: which user, which company, which role and which kind of database. The server also checks each time that the user is still a member.

A router then picks the database. Most companies share one, and a large company has its own. The tools don't need to know which one is used. I also added company settings, a list of my companies, and tools to invite and remove members. The server now has 12 tools.

To run it, from inside the step folder:

```powershell
npm install
npm run migrate:all
npm run dev
npm test
```

- `npm run set-tier -- <company id> dedicated HYPERDRIVE_RETAILER` gives a new, empty company its own database.
- `npm run verify-email -- local <email>` marks an invited person's email address as checked.
- These work on my dev databases. For the live ones, use `migrate:all:step`, `set-tier:step` and `verify-email -- live`.

## My decisions

The full record is in [TENANCY.md](TENANCY.md).

- **Hybrid, Pool and Silo (my choice).** Small and medium companies share one database, which keeps the cost low. A large company gets its own, for stronger isolation.
- **The company comes only from the verified token.** This is the bootcamp's rule. No tool takes a company ID or can switch company.
- **Checking an email address before someone can join.** Claude proposed the `verify-email` script, because the server can't send emails and anyone can sign up with another person's address. I asked why it was needed, and we kept it.
- **`remove_member`.** We kept it, so an admin can remove someone and their next request is refused.
- **Database tests run one after another.** Claude proposed this and I approved it, because those tests share one test database.
- **Two text changes after live testing.** Claude proposed them and I approved them. The order tool now says to ask before saving when a name isn't exact. The settings tool says that old settings may show for up to 5 minutes.
- **Single sign-on (instruction 6).** It is optional, and I skipped it.

## Test results

**Automated tests**

- **29 December 2026, before the two text changes:** 169 of 169 passed in one run.
- **After the two text changes:** all 169 passed again, but not in one run, because my Wi-Fi kept dropping. 154 passed on 30 December, in several runs. The other 15 (`settings` and `tenancy/tools`) passed on 29 December, and the code hasn't changed since. The type check passed too.

**Live server, my own company only (29 and 30 December 2026)**

- Without signing in, a call to `/mcp` got 401.
- **Claude:** the sales figures I checked matched the database. Wrong orders were refused. Five tries to reach another company's data showed nothing.
- **ChatGPT:** the figures matched too, and it asked before saving an order with a missing quantity. It said it can only see my company.
- **MCP Inspector:** it listed all 12 tools. An order with quantity 0 and an order with an extra `orgId` were both refused, and nothing was saved.
- **Pictures:** `claude.png` shows my last orders and Claude saying it can't show Rashid's. `chatgpt.png` shows my sales, and `chatgpt-refused.png` shows ChatGPT saying it can only see my company.
- **Found while testing:** after a settings change, the old value showed for a while. Claude also saved an order for "hassan bhai" without asking first. These two led to the text changes. On 30 December I tried "hassan bhai" again in a new Claude chat. This time it asked first, and nothing was saved. It also noticed that the order looked like a duplicate, so the new text may not be the only reason.

**Two companies on my laptop, not the live server (30 December 2026)**

Claude ran this with a script and made-up people. Ayesha's company was in the shared database, and Rashid's had its own.

- Each saw only their own company, orders, totals and settings.
- Ayesha's next-page cursor showed Rashid only Rashid's own orders.
- With Ayesha's company ID added, `create_order` was refused, and `list_orders` still showed only Rashid's orders.
- Sana joined Ayesha's company as a member and could list orders, but couldn't change settings or manage members. After Ayesha removed Sana, the next call was refused.
- Ayesha's 121 orders were only in the shared database, and Rashid's 121 only in the other one.

**Not done yet**

- The two-company test on the live server. The same kind of test passed on my laptop.
- Screenshots of a second company in Claude and ChatGPT. The pictures so far show only my own company.

## Practice

Practice:

## Reflection

- What I learned: The company must come from the signed-in token, never from what someone types. Small companies can share one database if every row has a company ID and the database hides the other rows, and a big customer can have its own database. A router picks the right one, so the tools don't need to know.
- What was hard, and how I got past it: Hyperdrive and the invitation flow were hard for me. I asked what the Hyperdrive ID was pointing to, and asked for simpler explanations until I could follow. My tests also failed with connection resets on one internet connection. I ran them again at home, we made the database tests run one after another, and then all 169 passed.
- What I will learn next on my own: I will follow one request from the sign-in, through the router, to the right database, until I can explain every step without help. Then I will write one small isolation test with Claude.
