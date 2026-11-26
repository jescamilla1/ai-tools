---
name: flow-recorder
description: Replay a route through a website as a quick pass or fail check, a set of screenshots, or a captioned video. Use when asked for a walkthrough, screen recording, demo video, "show how to get to X", "does this flow still work", "just screenshots of the steps", or to re-check user flows after a rebuild.
---

Dependency-free scripts next to this file (Node 22+, Chrome or Edge, no ffmpeg). A plan is a short JSON list of steps. The same plan can be replayed three ways; pick the cheapest one that answers the question.

| The user wants | Command | Cost |
|---|---|---|
| "Does it still work?" | `flows.mjs <folder> --mode run` | Seconds per flow, no files |
| "Just screenshots" | `walkthrough.mjs <plan> --mode shots` | Seconds, one image per step |
| "A video of this flow" | `walkthrough.mjs <plan>` | About twice the video's length |
| "Check every flow and show me" | `flows.mjs <folder>` | A video per flow, one page |
| "Check everything, video only what broke" | `flows.mjs <folder> --video-on fail` | Fast when all pass |

`flows.mjs` takes folders or plan files. Exit code 0 means every flow passed, 1 means one failed, 2 means it could not run.

## Write a plan

1. Find the route. Read the site's files or open it with a browser tool, and use the words visible on the page.
2. Save it beside the project, for example `.claude/page-review/flows/<name>.json`:

```json
{
  "name": "Reach and use the debt payoff calculator",
  "base": { "url": "https://dev.example.com" },
  "start": "/",
  "init": "localStorage.setItem('cookie-consent','denied')",
  "steps": [
    { "say": "Start on the home page." },
    { "scroll": "#pricing", "say": "Scroll down to Pricing." },
    { "click": { "text": "Free money tools" }, "say": "Select Free money tools.", "expect": { "url": "/tools/" } },
    { "type": "#amount", "text": "200", "say": "Enter an amount, for example 200.", "expect": { "in": "#amount", "has": "200" } }
  ]
}
```

`base` is `{ "url": ... }` for a running site or `{ "dir": ... }` for a folder of files, relative to the plan. `init` is JavaScript run before each page's scripts, for dismissing a cookie banner. `viewport` defaults to 1280 by 720.

Each step has at most one action, and a caption (`say`):

| Action | Does |
|---|---|
| `click` | Moves the pointer to the target and clicks. Waits for the next page if the click navigates. |
| `type` (with `text`, optional `"enter": true`) | Clicks the field, replaces its content, types. |
| `hover` | Moves the pointer to the target. |
| `scroll` | Scrolls the target into view and rings it. |
| `show` | Moves the pointer to the target and rings it. |

A target is a CSS selector, or `{ "text": "Visible label" }` to match the words on a control (links and buttons first, then headings). `"wait": 1500` holds longer after a step.

`expect` states what must be true after the step; every condition given has to hold:

| Condition | Meaning |
|---|---|
| `{ "url": "/tools/" }` | The address contains this text |
| `{ "see": target }` | That element is visible |
| `{ "in": "#total", "has": "200" }` | That element's text or value contains it |

A step passes if its target can be found and acted on. Without `expect`, that is all it proves. Add one wherever "the right thing happened" matters: the right page loaded, the right value shows, the error message appeared.

A plan with a typo is rejected before the browser starts, with the step number and what is wrong.

## After running

- Read the summary lines. For a failure the message names the step, the target and the page.
- For `shots` or `video`, look at two or three of the `steps/NN.jpg` stills to confirm each shows what its caption says.
- To hand the result to the user, publish `index.html` with the Artifact tool: `root` is the out folder, `files` is the list in `files.json` (flows) or the video plus everything in `steps/` (single walkthrough). Leave `captions.vtt` out; artifacts do not serve that type.

## Captions

One instruction per step, in the imperative, naming the control exactly as it reads on the page ("Select Free money tools"). Under 90 characters so it fits two lines.

## Rules

- Never record or replay a step that submits a real form, sends a message, pays or deletes. Stop at the point of submission and say so in the caption.
- Never put real credentials in a plan. For a site behind a login, start from a signed-in URL or use a test account.
- A target must be visible to be found. Open menus and accordions with their own step first.
- The output folder is cleared on each run. The scripts refuse a folder that holds the plans, the current folder, or files they did not create.
