# ai-tools

Tools and skills for working with Claude Code. No dependencies beyond Node 22+ and Chrome or Edge.

| Tool | What it does |
|---|---|
| [site-check](site-check/) | Reviews a finished web change in a real browser and audits pages for bugs. Runs by itself when Claude finishes UI work. |
| [walkthrough](walkthrough/) | Replays a route through a site as a quick pass or fail check, screenshots, or a captioned video. Also runs a folder of routes as tests. |
| [lib](lib/) | The building blocks the tools share: browser control, capture, comparison, pointer input. Each function can be used on its own. |
| [delegate](delegate/) | Routing rules and three fixed-tier agents (haiku, sonnet, opus) so each piece of work runs on the cheapest model that fits, in parallel where it can. |

## Install

```
git clone https://github.com/jescamilla1/ai-tools
node ai-tools/install.mjs
```

The installer links each tool into `~/.claude/skills`, copies the agents in `delegate/agents` into `~/.claude/agents`, and adds site-check's two hooks to `~/.claude/settings.json` (the previous file is saved beside it). Restart Claude Code afterwards. Update later with `git pull` and run the installer again.

| Flag | Effect |
|---|---|
| `--no-hooks` | Link skills and agents only |
| `--route-hook` | Also add delegate's prompt hook, which points Claude at the delegate skill when a message holds several requests |
| `--uninstall` | Remove the links, the agents it installed and its hooks |

It never overwrites a skill folder or agent file it did not create.
