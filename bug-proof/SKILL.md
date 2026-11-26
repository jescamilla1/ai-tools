---
name: bug-proof
description: Check whether a reported bug really happens before work starts, and show it is fixed afterwards. Use when given an issue, ticket or bug report about a web page ("reproduce this", "does this bug exist", "verify issue 123", "triage this ticket", "prove the fix"). Produces a verdict, a recording, and the questions worth asking before starting.
---

Before fixing anything, find out whether the bug exists and what the report leaves out. The script next to this file (`bug-proof.mjs`; Node 22+, Chrome or Edge, no installs) replays a short plan and records it. The plan's `expect` conditions state the CORRECT behaviour, so while the bug exists the run fails at that expectation. After the fix the same plan passes.

## Steps

1. **Read the report.** For a GitHub issue: `gh issue view <number> --json number,title,body,labels,author,comments,url`. Read the comments too; the real steps are often there. Pull out what should happen, what does happen, the steps given, and the environment.
2. **List what is missing or odd** before touching the browser: unstated environment, steps that skip something, "sometimes", a claim that conflicts with the screenshot. These become the questions.
3. **Look at the page** (its source, or a browser tool) to find real selectors and the exact words on the controls.
4. **Write the plan** beside the project, for example `.claude/page-review/bugs/<issue>.json`. It is a walkthrough plan (see the flow-recorder skill for the step format) plus an `issue` block:

```json
{
  "name": "Snowball option does nothing",
  "base": { "url": "https://dev.example.com" },
  "start": "/calculator/",
  "issue": {
    "number": 42, "repo": "org/site", "url": "https://github.com/org/site/issues/42",
    "title": "Snowball option does nothing", "labels": ["bug"],
    "expected": "Selecting Snowball marks it as selected.",
    "actual": "Nothing happens.",
    "steps": ["Open the calculator.", "Select Snowball."],
    "environment": "Desktop Chrome",
    "questions": [],
    "notes": []
  },
  "steps": [
    { "say": "Open the calculator." },
    { "click": "button[data-m='avalanche']", "say": "Select Avalanche, to confirm the control responds at all.", "expect": { "see": "button[data-m='avalanche'][aria-pressed='true']" } },
    { "click": "button[data-m='snowball']", "say": "Select Snowball. It should become selected.", "expect": { "see": "button[data-m='snowball'][aria-pressed='true']" } }
  ]
}
```

   Follow the reporter's steps as written first. Put the expectation on the step where the correct behaviour should be visible. Where it helps, add a control step that shows a neighbouring thing still works, so the failure is pinned to one place.

5. **Run it:** `node <skill>/bug-proof.mjs reproduce <plan.json>`

| Result | Exit | Meaning | Next |
|---|---|---|---|
| REPRODUCED | 0 | An expectation did not hold | Fill in `notes`, start the fix |
| NOT REPRODUCED | 1 | Everything passed | Do not start. Ask the reporter the questions; try their exact environment |
| COULD NOT TELL | 2 | A step could not be carried out | The plan is wrong, not the page. Fix the plan and run again |

6. **Fill in `questions` and `notes`** in the plan from what the run showed, then run `reproduce` again so the page includes them. Notes are observations with evidence: whether the console was clean, whether neighbouring controls work, whether the given steps were enough. Questions are things only a person can answer.
7. **Show the user** the page: publish `index.html` from the out folder with the Artifact tool (`root` is the out folder, `files` is the list in `files.json`). Lead with the verdict and the questions.
8. **After the fix:** `node <skill>/bug-proof.mjs prove <plan.json>`. The page then shows both recordings side by side. A pass only proves a fix if the earlier run reproduced the bug; the tool says so when it did not.

## Rules

- Never post to the issue, comment, label or close it unless the user asks for that in so many words. Draft the comment and show it.
- A reproduction on a dev server says nothing about production unless they run the same build. Say which site the run used.
- Do not reproduce by submitting real forms, paying, deleting or sending messages. If the bug sits behind such an action, stop before it and say so.
- "Not reproduced" is a finding, not a failure. Report it plainly with what was tried.
- Keep the plan. It is the regression check for this bug: move it into the project's flows folder once the fix is in.
