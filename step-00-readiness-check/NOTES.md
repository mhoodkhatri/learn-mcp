# Step 00: Readiness check: my notes

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v24.22.3 (updated from v24.18.0) |
| npm | 11.19.1 |
| git | 2.55.0.windows.2 |
| Wrangler (npx) | 4.173.1 |

## Results

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pending: I finish it by committing, tagging `step-00-done` and pushing this file in GitHub Desktop | Nothing yet |
| 2. The terminal | Yes | Nothing needed. A `$env:` variable lives only in the PowerShell window that set it |
| 3. Reading TypeScript | Yes, after a hint on question 2 | 14.8 Async and await, "What does await do?" (`fetch` returns a promise) |
| 4. HTTP, JSON and APIs | Yes, after a hint on the Bearer header | 14.7 JSON and REST APIs, "Where does the key go?" |
| 5. SQL basics | Yes | Nothing needed. Primary key `customers.id`, foreign key `orders.customer_id` |
| 6. Keeping secrets safe | Yes, after a hint on production secrets | Field guide F6, "Secrets" (`wrangler secret put`) |
| 7. Working with Claude in a Claude project | Yes | The bootcamp skills load from the fork's `.claude/skills` only inside this project (tested). "Never commit" is an instruction, not a permission |

## Reflection

- What I learned: An environment variable lives only in the terminal that set it, secrets go in `.dev.vars` locally and `wrangler secret put` in production, and a Bearer token tells the server who I am and what I'm allowed to do.
- What was hard and how I got past it: Reading TypeScript was the hardest part because I come from a Python background. Hints and book lesson 14.8 helped me understand `await` and promises.
- What I will learn next on my own: I will practise the TypeScript parts of chapters 13 and 14 of the book before and during Step 01.
