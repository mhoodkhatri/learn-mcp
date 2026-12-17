# A bad tool and a good one

Both tools save a note. The bad one is `do_it` in [src/bad-tool.ts](src/bad-tool.ts), which is not connected to the server. The good one is `create_note` in [src/index.ts](src/index.ts).

The model never sees the code inside a tool. It sees only the name, description, input schema and annotations, so those decide whether it calls the tool correctly.

| | Bad: `do_it` | Good: `create_note` | What goes wrong with the bad one |
| --- | --- | --- | --- |
| **Name** | Says nothing about notes | Uses the user's own words | An app that searches tools by name won't find it for "save a note" |
| **Description** | None | Says what it does, when to use it and what it can't do | The model has to guess when to call it |
| **Input** | One optional `data` text | Required `title`, `body` and `tag`, with limits | The model sends a different shape each time, or nothing at all |
| **Choices** | None | `tag` is one of four values | Every note is filed as `other`, so filtering by tag is useless |
| **Result** | `ok` | The saved note, with its ID | The model can't read or delete the note it just made |
| **Annotations** | None | Adds data, destroys nothing | The app can't tell whether the tool is safe |
| **Bad input** | Accepted and saved | Refused, with the reason | An empty note is saved and nobody notices |

## One request, two results

A sales rep says: "Called Ali at Karachi Foods, he wants a price list on Friday. Save that."

A likely call to the bad tool, which could just as well be worded another way:

```json
{ "data": "Ali price list" }
```

The customer and the day are lost, and the reply is only `ok`.

A likely call to the good tool:

```json
{
  "title": "Called Ali at Karachi Foods",
  "body": "Wants a price list on Friday",
  "tag": "call"
}
```

The schema asks for each part, so the model has a place to put everything the rep said.

## Why the good one is called correctly more often

Each part of the good design removes a guess. The name and description remove the guess about **which** tool to call. The schema removes the guess about **what** to send. The result and the errors remove the guess about **what to do next**.

This is reasoning from the two designs, not a measurement. The tool-selection test in Claude and ChatGPT shows how the good tools do in practice.
