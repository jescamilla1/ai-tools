# page-review

Check a web change in a real browser when the work is done, without having to ask.

- **Review**: compares the site before and after a change. Shows only the sections that look different, lists new problems (console errors, failed requests, overflow, contrast, broken behaviour) and ignores ones that were already there.
- **Audit**: inspects one page at three widths and lists issues by severity, each with text ready to paste into a tracker.
- **Hook**: when Claude Code finishes a turn that changed UI files, it runs the review itself, waits for a rebuild if the site is remote, and sends a desktop notification when it is done.

One script, no dependencies. Needs Node 22+ and Chrome or Edge. Works on a folder of static files or on any URL you can open, including a dev server on another machine.

## Install

```
git clone https://github.com/jescamilla1/ai-tools
node ai-tools/install.mjs
```

The installer (in the repo root) links each tool into `~/.claude/skills` and adds two hooks to `~/.claude/settings.json` (it saves the previous file beside it). Restart Claude Code afterwards. `--no-hooks` links the skill only; `--uninstall` removes both. Update later with `git pull`.

The hooks do nothing in projects that have no config file.

## Set up a project

Add `page-review.config.json` to the project root, or `.claude/page-review.config.json` to keep it out of the repo.

A running site (local dev server, staging, an EC2 box):

```json
{ "name": "Client portal", "target": { "url": "https://dev.example.com" }, "pages": ["/", "/pricing", "/account"] }
```

A folder of files:

```json
{ "name": "Marketing site", "target": { "dir": "." } }
```

For a running site, save a baseline before you start a change:

```
node ~/.claude/skills/page-review/check.mjs snapshot
```

| Key | Default | Meaning |
|---|---|---|
| `target` | `{ "dir": "." }` | `{ "dir": ... }` or `{ "url": ... }` |
| `before` | `git` for a folder, `snapshot` for a URL | What to compare against. `{ "url": ... }` compares against another live site |
| `pages` | `sitemap.xml` | List of paths to check |
| `scope` | whole pages | CSS selector. Review only these elements, for example `".pricing-card"` |
| `ignore` | none | CSS selectors removed before capture: ads, rotating banners, timestamps |
| `widths` | `[1280, 375]` | Viewport widths for reviews |
| `phoneUserAgent` | `true` | Send a phone user agent at widths under 500, for sites that pick their mobile layout by user agent |
| `init` | none | JavaScript run before each page's own scripts, for example to dismiss a cookie banner |
| `waitMinutes` | `30` | How long `review --wait` holds for a rebuild |
| `watch` | common web extensions | Regex of file names that count as UI for the hook |
| `headersEnv` | `PAGE_REVIEW_HEADERS` | Environment variable holding JSON request headers, for sites behind a login |

Add `.claude/page-review/` to `.gitignore`. Baselines, captures and reports live there.

## Commands

```
node check.mjs review [--base <ref>] [--pages a,b] [--scope <selector>] [--wait]
node check.mjs snapshot [--pages a,b] [--scope <selector>]
node check.mjs audit <page>
node check.mjs shots <page> [--widths 1280,375] [--scope <selector>]
node check.mjs render review|audit
node check.mjs skip
```

`shots` captures the sections of one page as images in `out/shots/` and prints their paths. It compares nothing and runs no checks. Use it to look at a page.

If there is no baseline, `review` stops and tells you to run `snapshot`. It never saves one on its own. A snapshot is written beside the old baseline and moved into place only when it finishes, so a failed run leaves the old baseline alone. `snapshot --pages` adds to the saved baseline and must use the same scope as it. A baseline saved by an older version of the tool has to be saved again.

Exit code 0 is clean, 1 means problems were found, 2 means it could not run, so the same script can gate a commit or a CI job.

Pages can be written with or without a leading slash. In Git Bash on Windows, leave the slash off (`--pages pricing,account`): Git Bash rewrites arguments that start with a slash.

### Working on one component

Most changes touch one part of a page. Two things keep the review focused:

- Without any option, only the sections whose pixels changed are reported, and tall sections are cut into bands, so a one-component change shows up as one or two rows.
- `--scope ".pricing-card"` captures only matching elements. With a saved baseline, take the baseline with the same scope first (`snapshot --scope ...`).

Problems (errors, overflow, contrast, behaviour) are always checked for the whole page, because a component change can break something elsewhere.

### Dynamic content

When a section differs, the current version is loaded up to twice more as a fresh visitor. A section that also differs between those loads is reported as dynamic content and not counted as a change. Content that stays the same within a run but changes between runs (an ad picked once per session) can still slip through; list it under `ignore`.

## Testing the tool itself

`review --mutate change.js` runs a script in the current version after it loads, to simulate a change on a site you cannot edit. It was used to check the tool against five public sites: a headline change on the Bootstrap carousel example, low-contrast footer links on GOV.UK (scoped to the footer), a disabled menu button on MDN, a phone-only overflow and a broken image on Wikipedia, and an audit of the W3C "before and after" accessibility demo.

## What it cannot tell you

Whether a change looks right. The script narrows a change down to the sections that differ and puts them side by side on contact sheets; a person or Claude still has to look. It does not exercise anything behind an action it has no check for; add page-specific checks in `.claude/page-review/checks/` as you find gaps. Very long pages are slow (a 20,000px page takes about two and a half minutes per run).
