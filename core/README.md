# core

Building blocks shared by the tools in this repo. Each file has one job, and every exported function can be used on its own. Nothing here prints, exits the process, reads `process.argv`, or keeps state between calls: functions take what they need as parameters and return a value or throw.

Requires Node 22+ and Chrome or Edge. No packages.

| File | Use it to | Exports |
|---|---|---|
| `browser.mjs` | Start headless Chrome and talk to a page | `openBrowser`, `findChrome` |
| `page.mjs` | Size the page, pause motion, navigate, wait for it to settle | `setViewport`, `setReducedMotion`, `addInitScript`, `setExtraHeaders`, `navigate`, `settle`, `hide`, `rememberWidth`, `watchNavigation` |
| `capture.mjs` | Take screenshots and divide a page into blocks | `screenshot`, `screenshotViewport`, `blockFinderScript`, `listBlocks`, `reportScale` |
| `problems.mjs` | Collect console errors and failed requests | `watchProblems` |
| `image.mjs` | Compare two screenshots | `pixelDiff`, `decodePng`, `hashOf` |
| `pointer.mjs` | Find elements, move the mouse, click, type | `locate`, `createPointer`, `typeText`, `describeTarget` |
| `serve.mjs` | Serve a folder or a handler on a free local port | `serveFolder`, `listen`, `contentType` |
| `output.mjs` | Prepare an output folder safely, fill a report template | `prepareOutDir`, `fillTemplate`, `listFiles` |
| `args.mjs` | Parse command-line arguments | `parseArgs`, `pageList`, `unmangle` |
| `project.mjs` | Find and load a project's config, detect changed UI files | `findConfig`, `loadConfig`, `extraHeaders`, `uiFingerprint`, `readStamp`, `writeStamp`, `toPagePath`, `slugOf`, `pagesInSitemap` |

## Example: screenshot one section of a page

```js
import { openBrowser } from './core/browser.mjs';
import { setViewport, addInitScript, navigate, settle } from './core/page.mjs';
import { blockFinderScript, listBlocks, screenshot } from './core/capture.mjs';
import fs from 'node:fs';

const session = await openBrowser();
try {
  await addInitScript(session, blockFinderScript());
  await setViewport(session, { width: 1280 });
  await navigate(session, 'https://example.com/');
  await settle(session);
  const hero = (await listBlocks(session))[0];
  fs.writeFileSync('hero.jpg', await screenshot(session, { y: hero.y, width: 1280, height: hero.h }));
} finally {
  await session.close();
}
```

Always close the session in a `finally`, so Chrome and its temporary profile are cleaned up when something throws.
