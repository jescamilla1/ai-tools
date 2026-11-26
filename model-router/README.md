# model-router

Get each piece of work done on the cheapest model that fits, in parallel where it can be.

Claude Code cannot change the main session's model or effort from a skill or a hook. What it can do is choose who does each piece of work: a subagent runs on the model and effort written in its definition. This tool supplies:

- **Three agents** with fixed tiers, copied into `~/.claude/agents`:

  | Agent | Model, effort | For |
  |---|---|---|
  | `scout` | haiku, low | Lookups, searches, reading, fact checks. Read-only. |
  | `builder` | sonnet, medium | Building something whose design is decided. |
  | `senior` | opus, high | Design, review, hard debugging, trade-offs. |

- **A skill** ([SKILL.md](SKILL.md)) with the routing table, how to split one request into parallel parts, how to give several separate requests a lead agent each that does its own delegation, and when not to delegate.
- **An optional hook** (`route-hook.mjs`, installed with `node install.mjs --route-hook`). When a message looks like several requests it adds one line of context pointing Claude at the skill. Ordinary prompts get nothing added.

## Worth doing by hand

Agent definitions without a `model` line inherit the main session's model, which is usually the most expensive one. Check your own with:

```
grep -L "^model:" ~/.claude/agents/*.md
```

and give each a `model` (and `effort`) that matches its job.

For large, unrelated requests, separate background sessions isolate better than subagents: `claude --bg --model sonnet "..."` runs each in its own git worktree.

## Status

First version. The routing rules are written from the Claude Code documentation and have not yet been measured on real work.
