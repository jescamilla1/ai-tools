---
name: page-review
description: Check a web change in a real browser, or audit a page for bugs. Use when the user finishes a UI feature or update ("review my changes", "does it look right", "did I break anything"), when a Stop hook says UI files changed, or when asked to audit a page or find issues to raise. Runs a headless-Chrome script, then a short look at contact sheets, and reports.
---

One dependency-free script (`check.mjs` next to this file; Node 22+, Chrome or Edge). It reads `page-review.config.json` from the project. Run it from the project folder. Output lands in the project's `.claude/page-review/out/`.

Keep this cheap: trust the script's summary, read sheets rather than single captures, and only open more when something looks wrong.

## Review a finished change

```
node <skill>/check.mjs review            # add --wait for a remote site that is still rebuilding
node <skill>/check.mjs review --pages /,/pricing
```

What "before" is depends on the project config:
- `git` (a folder of files): the last commit, or upstream if everything is committed. `--base <ref>` overrides.
- `snapshot` (a remote URL): the baseline saved by `check.mjs snapshot`. With `--wait` the script holds until the home page stops matching the baseline and stops changing, so run it in the background and carry on.
- `{ "url": ... }`: another live site, such as production.

The summary prints one line per page that differs or has a NEW problem, with its contact sheets. Pages that look the same are only counted. Exit 1 means a new problem.

For a change to one component, add `--scope "<css selector>"` to capture only those elements (with a saved baseline, the baseline must have been taken with the same scope). Problems are still checked page-wide. Sections listed as "ignored, differs on every load" are dynamic content such as ads; if one keeps showing up as a difference, add its selector to `ignore` in the config. In Git Bash on Windows write pages without a leading slash (`--pages pricing,account`).

Then:
1. If nothing differs and there are no new problems, say so in one line and stop.
2. Read the listed sheets (`out/review/sheets/*.jpg`). Each shows several sections, before on the left, after on the right. Judge: does it match what the user set out to do, is anything misaligned, clipped, wrapping badly, or changed in one place and missed in another. Start with pages the user edited; for a site-wide CSS change, sample a few of the rest.
3. Only if a sheet is unclear, read the full capture: `out/review/img/<page>-<width>-<section>-after.jpg`.
4. Report to the user: new problems first, then what you saw, then what was not checked. Keep it short.
5. For a remote baseline, once the user accepts the change run `check.mjs snapshot` so the next review compares against it.

Publish the report page only when the user asks or something needs their eyes. Write findings to `out/review/notes.json`, run `check.mjs render review`, then publish `out/review/index.html` with the Artifact tool (`root` = `out/review`, `files` = everything in `img/`). Reuse the link saved in `out/review/artifact-url.txt` if it exists; save it there after a first publish.

```json
{ "title": "Short name of the change", "intent": "What the user set out to do.", "summary": "Verdict in a sentence or two.",
  "reviewed": true,
  "pages": { "/": { "eye": [ { "section": "pricing", "title": "Short statement", "body": "What is wrong and where." } ] } },
  "limits": [ "What was not checked." ] }
```

Without a baseline, `review` stops with exit 2 and says to run `check.mjs snapshot` first; it does not save one itself. A snapshot only replaces the old baseline when it finishes. A page that does not load counts as a new problem, and a page with no sections is reported as a warning, never as "looks the same".

## Look at a page

```
node <skill>/check.mjs shots about.html [--widths 1280,375] [--scope "<css selector>"]
```

Saves each section of the page as a JPEG in `out/shots/` and prints the paths. No comparison, no checks. Read the images you need.

## Audit one page

```
node <skill>/check.mjs audit about.html
```

Lists issues by severity at 375, 768 and 1280: layout, contrast, accessibility, content and SEO, links, images, console and network. Each line includes an example location. The script finds the mechanical issues; before reporting, drop false positives (check the crop in `out/audit/img/issue-*.jpg` for anything surprising) and, when the user wants a full audit, also use the page through a browser tool: click every control, submit forms empty and with bad input, try edge-case numbers in calculators. Add what you find to `out/audit/notes.json` (`issues: [{ severity, category, title, detail, fix, where, viewports }]`, plus `summary`, `checked`, `limits`), run `check.mjs render audit`, and publish as above. The report has a "Copy as issue" button per finding.

## Behaviour checks

`checks/_generic.js` here runs on every page (mobile menu, expandable answers, in-page links, images). A project adds its own in `.claude/page-review/checks/<page>.js`, named after the path with slashes as dashes (`/` is `home.js`). Each is one async arrow function run in the page that returns `{ name: { label, desc, pass, observed } }`. Guard each check on its markup existing. Never submit a form with valid data. When a review misses a behaviour bug, add a check for it.

## Setting up a project

Create `page-review.config.json` in the project root (or `.claude/page-review.config.json` to keep it out of the repo):

```json
{ "name": "My site", "target": { "url": "https://dev.example.com" }, "pages": ["/", "/pricing", "/account"] }
```

`target` is `{ "dir": "dist" }` for files on disk or `{ "url": ... }` for a running site. `pages` defaults to the site's `sitemap.xml`. Optional: `before`, `widths`, `init` (JS run before each page's scripts, for example to dismiss a cookie banner), `waitMinutes`, `watch` (regex of file extensions that count as UI), `headersEnv` (name of an environment variable holding JSON request headers, for sites behind a login; never put credentials in the config). For a remote target, run `check.mjs snapshot` once before the first change. Add `.claude/page-review/` to `.gitignore`.

## Gotchas

- Captures use reduced motion and the project's `init`, so both versions rest in the same state. Motion and anything `init` dismisses are not what a first visitor sees.
- Sections are the page's top-level blocks (`header`, children of `main`, `footer`). A block without an id is keyed by position, so inserting one above it shows as one removed and one added.
- Captures stop at 5000px tall. The report holds about 220 images; rerun with `--pages` if a site-wide change exceeds it.
- Contrast over gradients reports the worst colour stop and is marked for a look by eye. Same-colour text is treated as a deliberate redaction.
- Third-party scripts gated on the live domain, and server headers or redirects, are not exercised against a local folder.
