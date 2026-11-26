---
name: walkthrough
description: Record a captioned video that shows how to reach a feature or complete a task on a website. Use when asked for a walkthrough, screen recording, demo video, "show how to get to X", or a how-to with subtitles. Produces an MP4, a subtitle file, and a page with the video and written steps.
---

One dependency-free script (`walkthrough.mjs` next to this file; Node 22+, Chrome or Edge, no ffmpeg). It replays a list of steps in headless Chrome with real mouse and keyboard input, and records the result with a visible cursor, a ring around each target, and a caption bar under the picture.

## Make one

1. **Find the route.** Read the site's files or open it with a browser tool and work out the shortest path a visitor would take. Use the words visible on the page.
2. **Write the steps** as JSON, next to the project (for example `.claude/site-check/walkthroughs/<name>.json`):

```json
{
  "name": "Find the debt payoff calculator",
  "base": { "url": "https://dev.example.com" },
  "start": "/",
  "init": "localStorage.setItem('cookie-consent','denied')",
  "steps": [
    { "say": "Start on the home page." },
    { "scroll": "#pricing", "say": "Scroll down to Pricing." },
    { "click": { "text": "Free money tools" }, "say": "Select Free money tools." },
    { "type": "#amount", "text": "200", "say": "Enter an amount, for example 200." },
    { "hover": ".chart", "say": "The chart updates as you type." }
  ]
}
```

`base` is `{ "url": ... }` for a running site or `{ "dir": ... }` for a folder of files, relative to the JSON file. `init` is JavaScript run before each page's scripts, for dismissing a cookie banner. `viewport` defaults to 1280 by 720.

Each step has a caption (`say`) and at most one action:

| Action | Value | Does |
|---|---|---|
| `click` | target | Moves the cursor there and clicks. Waits for the next page if it navigates. |
| `type` | target, with `text` (and `"enter": true`) | Clicks the field, replaces its content, types. |
| `hover` | target | Moves the cursor there. |
| `scroll` | target | Scrolls it into view and rings it, without moving the cursor. |
| `show` | target | Moves the cursor there and rings it. |

A target is a CSS selector, or `{ "text": "Visible label" }` to match by the words on a control (links and buttons first, then headings). Prefer text targets for links and buttons, selectors for fields. Add `"wait": 1500` to hold longer after a step.

3. **Record:** `node <skill>/walkthrough.mjs <steps.json> --out <folder>`. Encoding takes about as long as the video runs.
4. **Check it.** The script prints how many steps were recorded and stops at the first target it cannot find, naming it. Read two or three of the `steps/NN.jpg` stills to confirm each shows what its caption says.
5. **Deliver.** Publish `index.html` with the Artifact tool (`root` = the out folder; `files` = the video and every file in `steps/`; leave `captions.vtt` out, artifacts do not serve that type). The MP4 can also be shared directly.

## Writing captions

One instruction per step, in the imperative, naming the control exactly as it reads on the page ("Select Free money tools"). Under 90 characters so it fits two lines. Say what to do, then what happens only when it is not obvious. Each caption stays on screen long enough to read: at least 2.2 seconds, longer for longer text.

## Gotchas

- Never record a step that submits a real form, sends a message, pays, or deletes. Stop the walkthrough at the point of submission and say so in the caption.
- Do not type real credentials into a recording. For a site behind a login, start from a URL that is already signed in, or record against a test account.
- A target must be visible to be found. Open menus and accordions with their own step first.
- The cursor rests where it last clicked, so after a page change it may sit over unrelated content until the next step.
- Captions are drawn under the picture and are part of the video. `captions.vtt` holds the same text for players that support subtitle tracks.
