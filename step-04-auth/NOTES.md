# Step 04 notes: Auth with Better Auth, Companies and Roles

Live server: https://learn-mcp-step-04.m-hoodkhatri7.workers.dev/mcp
Route: On my own (also learning in FDE-102 with Sir Junaid Shaukat)
Hours: total 9 (about 6 understanding the concepts of the whole step, which were completely new to me, and about 3 building, testing and debugging)

## What I built and how to run it

Until step 03 anyone with the URL could use my notes server, and everyone shared the same notes. In this step the server got a front door:

- **Sign-in with OAuth.** When Claude or ChatGPT connects, my server answers `401` and points them to its sign-in server. The person signs in (or creates an account) on my own sign-in page, then sees an "Allow Claude to use your notes?" page that says which site they will return to. After Allow, the app gets a signed access token (a visitor pass) and sends it on every call.
- **Better Auth + D1.** Better Auth runs the sign-in server inside the same Worker, at `/api/auth`. Users, sessions, apps and companies are stored in a D1 database (`learn-mcp-step-04-auth`). The notes stay in Workers KV (`learn-mcp-step-04-notes`).
- **Companies and roles.** Every new user gets their own company ("<name>'s company") with the role **admin**, using Better Auth's organization plugin. The company is written into the token (`org_id`) when the user connects. If a user belongs to more than one company, a "Which company?" page appears; with only one, it is chosen automatically.
- **Per-user notes.** Every note key now starts with the company and the user: `org:<orgId>:user:<userId>:note:<id>`. The company and user come only from the verified token, never from tool input, so one user can't see another user's or another company's notes.
- **A new admin-only tool, `list_company_members`.** It lists the people in my company. A member who is not an admin gets "Forbidden (403)".

To run it, from inside the step folder:

```powershell
npm install
npm run dev
npm test
npm run deploy
```

`npm test` runs 39 tests in 5 files. Local secrets live in `.dev.vars` (git-ignored); only `.dev.vars.example` is committed. The deployed `BETTER_AUTH_SECRET` is stored in Cloudflare and was set without ever showing it in chat.

## My decisions

- **Email and password sign-in** for now. It is the simplest way for a small client; company login (SSO) can be added later for big clients.
- **The role is checked in the database on every call**, not trusted from the token. So if someone is removed from a company or made a member instead of admin, it takes effect on their very next call. A test removes a user and checks they get `403` straight away.
- **No company or user ID in any tool's input.** The company comes only from the token chosen at sign-in. There is no "switch company" tool.
- **Better Auth's plain `/token` endpoint is switched off** (`disabledPaths: ["/token"]`). MCP apps get tokens only through the proper OAuth flow, so there is no side door. The live server answers `404` there.
- **Our own CIMD fetcher** (`src/cimd-fetch.ts`). Better Auth's ready-made one only works in Node, so I have a Workers version. It only downloads `https` files from public names, never follows a redirect (301, 302, 303, 307, 308), lets `304 Not Modified` through so a saved copy can be re-used, and gives up after 5 seconds.
- **Things I changed in how Claude worked with me:** I asked Claude to redo the live tests one message at a time, written like a normal user, with a screenshot after each. I also told Claude never to press **Allow** or sign in for me in my browser. That decision must be mine.

## How Claude and ChatGPT connect (CIMD or DCR)

I checked the sign-in database after connecting both apps. **Both used CIMD** (the app's own public description file), not DCR (registering itself on my server):

| App | Its client ID |
| --- | --- |
| Claude | `https://claude.ai/oauth/mcp-oauth-client-metadata` |
| ChatGPT | `https://chatgpt.com/oauth/client.json` |

Only the MCP Inspector on my laptop used DCR. A note I saved in Claude showed up in ChatGPT too, because it was the same person and the same company.

Something I noticed: right after saving a note, `list_notes` sometimes showed nothing for about a minute, while reading the note by its ID worked at once. This is how Workers KV works: listing keys can be up to about 60 seconds behind. It will go away in step 05, when the data moves to Neon.

## Security review

| Check | What I found | How it is checked |
| --- | --- | --- |
| Tokens | Signature, issuer, audience (`/mcp`) and expiry are all checked on every call | Tests: no token, made-up, tampered, made for another app, expired (all `401`). Shown live in Chrome: no token, `hello`, and a forged token claiming company `org_ABC123` all got `401` |
| Redirect addresses | Only the address an app registered is used; `http` (non-local) and `javascript:` addresses are refused | Test: an unregistered address goes to our own error page, never to the fake site. Shown live in Chrome |
| Secrets | `.dev.vars` is git-ignored; the real secret is only in Cloudflare; nothing secret in the code | `git check-ignore` |
| CORS | Another website can't sign in, read my session or call `/mcp` through my browser | Shown live in Chrome from example.com: all three blocked |
| CIMD fetcher | Redirects refused, `304` allowed, unsafe addresses refused before going online | 12 tests with a fake internet |

**Known issues I left for later:**

- **Anyone can register an app on the live server (DCR is open).** They still can't get in without a user's password and Allow, but they could fill the database with junk. Since Claude and ChatGPT both use CIMD, DCR could be switched on only for local testing.
- **The login "too many tries" limit is weak on Workers.** Better Auth counts tries in memory, and Cloudflare runs many copies of the Worker, each with its own memory. I plan to fix this with Durable Objects in step 11.

## Screenshots

- `claude.png`: Claude listing my company's members, with me as admin. `claude-1` to `claude-7` show, one message each: saving a note, listing notes, deleting a duplicate, team members, asking for another company's notes (refused), an unknown note ID, and a badly formed ID (refused by the server's input check).
- `chatgpt.png`: ChatGPT listing the note I saved from Claude. `chatgpt-1` to `chatgpt-4` show the Allow page, listing notes, saving a note, and team members.

## Practice

Practice:

## Reflection

- What I learned: How a remote MCP server signs people in with OAuth: the server answers 401, the app finds the sign-in server, the person signs in and presses Allow, and the app gets a signed token it shows on every call. I also learned that the company must come from that verified token, never from what a tool is asked, and that the role is checked in the database on every call, so removing someone works straight away.
- What was hard, and how I got past it: The whole step was new to me, and it took me about 6 hours to understand its concepts; CIMD and PKCE were the hardest. I asked Claude to explain each idea very simply, step by step, before writing any code. Then I watched the real sign-in in the MCP Inspector, Claude and ChatGPT, and checked in the database that both apps really used CIMD. The live tests also confused me at first, because a new note didn't show in the list for about a minute; I learned that this is how Workers KV listing works, not a bug.
- What I will learn next on my own: I will study the security part of this step in more detail (tokens, redirect addresses, CORS and the CIMD fetcher), because in AI development security is the most important part.
