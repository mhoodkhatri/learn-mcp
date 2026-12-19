# Step 02 notes: Designing Good Tools

Live server: https://learn-mcp-step-02.m-hoodkhatri7.workers.dev/mcp
Route: On my own (also learning in FDE-102 with Sir Junaid Shaukat)
Hours: total 3 to 4

## What I built and how to run it

A notes server with four tools: `list_notes`, `get_note`, `create_note` and `delete_note`. The notes are stored in Cloudflare Workers KV. There is no sign-in yet, so it holds only made-up notes.

Run these from inside `step-02-tool-design/`:

```powershell
npm install
npm run dev
npm run typecheck
npm test
npm run deploy
```

`npm run dev` serves the tools at `http://localhost:5173/mcp`. Deploying needs `npx cf auth login` once.

## My decisions

- `list_notes` doesn't return the full text of each note, because that would clutter the model's context. To read the full text there is another tool, `get_note`, which needs a valid ID.

## Bad tool and good tool

The full comparison is in [COMPARISON.md](COMPARISON.md).

- `do_it` tells the AI to do something, but what it does is not defined, and it has no clear parameter.

## Tool-selection test

| Prompt | Claude | ChatGPT |
| --- | --- | --- |
| I just called Ali at Karachi Foods. He wants a price list on Friday. Save that for me. | Right tool | Saved |
| I visited Sara at Lahore Traders today and she may order 50 cartons in January. Please keep a record of it. | Right tool | Saved |
| Which customers have I written something down about? | Right tool | Right tool |
| What exactly did Ali want, and by when? (new chat) | Right tools | Missed: asked for Gmail or a pasted message |
| I don't need the Lahore Traders one any more. Get rid of it. | Asked first, then deleted | Deleted |

After the miss, the descriptions of `list_notes` and `get_note` were changed to start with what a customer said, asked for or wants.

| Retest in ChatGPT, each in a new chat | Result |
| --- | --- |
| What exactly did Ali want, and by when? | Still missed |
| What did Ali at Karachi Foods want, and by when? | Still missed: it kept checking Gmail |
| Check my customer notes: what did Ali at Karachi Foods want, and by when? | Right answer, from the saved note |

## Practice

Practice:

## Reflection

- What I learned: I learned what a good tool looks like: a clear name, a description that says when to use it, strict inputs, typed output, safety hints, and errors that say what to do next. The model never sees my code. It picks a tool from its name, description and input schema. A tool called `do_it` that takes `data` tells the AI to do something, but not what it does or what to send. I also learned that notes can't be kept in the server's memory, because Cloudflare runs many copies of it, so they go in Workers KV.
- What was hard, and how I got past it: The syntax in `notes.ts` was quite hard to understand, and I am still working on understanding it. The line-by-line explanation and comparing it with Python helped. Testing was also hard: ChatGPT didn't find Ali's note when I asked "What exactly did Ali want, and by when?" We changed two tool descriptions and I tested again, but it still failed. When I asked it to check my customer notes, it found the right answer. So a good description helps, but the question also needs a clue about where to look.
- What I will learn next on my own: I will write three different descriptions for the same tool and test each one with the same question, to see which words make the model choose it.
