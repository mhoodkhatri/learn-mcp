# Step 01: Hello World: my notes

Live MCP URL: https://learn-mcp-step-01.m-hoodkhatri7.workers.dev/mcp

A small remote MCP server on Cloudflare Workers with two tools and no sign-in yet:

- `greet`: takes a `name` and returns a greeting.
- `get_time`: takes an optional `timezone` (an IANA name such as `Asia/Karachi`, UTC by default) and returns the current time.

## Run it on my computer

Run every command from inside `step-01-hello-world/`, because that is where `package.json` is.

```powershell
npm install
npm run dev
```

The server is then at `http://localhost:8787/mcp`. To open it in the MCP Inspector, leave it running and use a second window:

```powershell
npx @modelcontextprotocol/inspector@2.19.0 --server-url http://localhost:8787/mcp --transport http
```

## Test it

```powershell
npm run typecheck
npm test
```

The test sends 20 `greet` calls at once and checks that each reply has its own name. It fails if the server, or a caller's name, is shared between requests.

## Deploy it

```powershell
npx wrangler login
npm run deploy
```

Signing in is needed only once. A new Cloudflare account also needs a `workers.dev` subdomain before its first deploy.

## Problems I hit

- `npm install` finished without `@cloudflare/workerd-windows-64`, so the type check failed. Running `npm install` again fixed it.
- The first deploy stopped because my new Cloudflare account had no `workers.dev` subdomain.
- The live address gives a 404 without `/mcp` at the end.

## Reflection

- What I learned: An MCP server offers tools that Claude and ChatGPT can call over the internet, and the model chooses a tool by reading its name and description.
- What was hard and how I got past it: The MCP server code was hard for me, especially keywords like the Zod schema, what the MCP handler does, and how a new MCP server starts for each request. Comparing it with Python helped. A Zod schema checks a tool's input, like a Pydantic model. The handler is created once, and for every request it calls `createServer()` to build a new server.
- What I will learn next on my own: I will try the opposite design as an experiment on my computer. Instead of a new MCP server for each request, all users will share one server. Then I will run the 20-request test, check the output and explain what I see.
