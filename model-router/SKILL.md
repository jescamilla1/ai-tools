---
name: model-router
description: Decide which model and effort a task needs, and split work across parallel subagents. Use when a request has several independent parts, when the user sends several separate requests at once, when a task mixes lookups, building and review, or when the user asks to delegate, parallelise, or use the right model.
---

The main session's model and effort cannot be changed by a skill or a hook. What can be chosen is who does each piece: every subagent runs on the model and effort in its definition, or on the `model` and `effort` passed in the Agent call.

## Pick the tier by what a mistake costs

| Work | Agent | Model, effort |
|---|---|---|
| Find, search, read, list, check a fact, summarise one source | `scout` | haiku, low |
| Build or edit something whose design is already decided | `builder` | sonnet, medium |
| Fix a bug in existing code, or build where edge cases matter | `builder` with `effort: "high"` | sonnet, high |
| Design, review, security, a bug that resisted one attempt, a choice between approaches | `senior` | opus, high |

A project's own agents (a planner, a reviewer, a domain specialist) beat these generic ones when one fits. Keep the hardest, most context-dependent piece for the main session.

Do not delegate at all when the task is a handful of tool calls, when the pieces depend on each other step by step, or when writing the brief would take longer than doing the work. Every agent costs a brief on the way in and a summary on the way out, and neither side sees what the other missed.

## One request with several parts

1. List the parts. Mark which are independent (no shared files, no part needs another's result).
2. Send the independent parts in one message as parallel Agent calls. Run dependent parts in order, feeding results forward.
3. Give each agent a brief that stands alone: the goal, what is already known or ruled out, the exact files or URLs, the constraints, what "done" looks like, and the shape of the report. Assign files so two agents never edit the same one.
4. When results return, check them before relying on them: read the diff or the cited lines. A finding nobody verified is a claim.
5. For anything that matters, have `senior` review the combined result with the code, not with your conclusion.

Typical shape: `scout` agents gather facts in parallel, the main session decides, `builder` agents implement separate pieces in parallel, `senior` reviews.

## Several separate requests at once

Each request becomes its own lead agent, launched in the same message, and each lead does its own delegation (subagents can spawn subagents, three levels deep by default). Use a `general-purpose` or `builder` lead on sonnet for requests that are mostly building, and tell it in the brief that it may use `scout` and `senior`. Keep requests that touch the same files in one agent, or run them one after the other.

For requests that are large and unrelated, separate background sessions isolate them better: `claude --bg --model sonnet "..."` gives each its own git worktree, so they cannot collide. Suggest that to the user; it is theirs to start.

Report back per request, in the order the user asked, with what was done, what was verified, and what is still open.

## Cost sense

- The main model is the most expensive seat. A lookup done by `scout` and a build done by `builder` cost a fraction of doing them inline on it.
- More than about five agents at once rarely helps and multiplies tokens. Twenty is the default ceiling.
- An agent that inherits the main model (no `model` in its definition) is as expensive as the main session. If the project's agents have no model set, say so to the user once and suggest values.
- Effort above `high` is for hard problems only; it has diminishing returns.
