// shots: capture a page's sections as images, to look at. No comparison and no checks.
import fs from 'node:fs';
import path from 'node:path';
import { prepareOutDir } from '../../core/output.mjs';
import { slugOf } from '../../core/project.mjs';
import { openCaptureBrowser, snapPage, failedToLoad, loadFailure } from '../snap.mjs';
import { openSite } from '../site.mjs';
import { reportDir } from '../report.mjs';

const SECTION_NUMBER_DIGITS = 2;

/**
 * Capture one page's sections at each width into `out/shots/`.
 *
 * @param {{ config: object, headers: object, cleanup: object, log: (line: string) => void }} context
 * @param {{ page: string, widths?: number[], scope?: string }} options Widths default to the config's.
 * @returns {Promise<{ exitCode: 0, page: string, files: Array<{ width: number, file: string, label: string, height: number }>, warnings: string[] }>}
 *   Throws when the page does not load.
 */
export async function shotsCommand(context, { page, widths, scope }) {
  const { config, headers, cleanup } = context;
  try {
    const outDir = prepareOutDir(path.join(config.out, 'shots'), [config.root, config.target.dir || config.root]);
    const site = await openSite(config);
    cleanup.add(site.close);
    const browser = await openCaptureBrowser({
      init: config.init, scope: scope ?? config.scope, headers, ignore: config.ignore, phoneUserAgent: config.phoneUserAgent,
    });
    cleanup.add(browser.close);

    const files = [];
    const warnings = [];
    for (const width of widths || config.widths) {
      const snap = await snapPage(browser, { origin: site.origin, page, width, png: false, measure: false });
      if (failedToLoad(snap)) throw new Error(loadFailure(snap));
      warnings.push(...snap.warnings.map(text => `${width}px: ${text}`));
      snap.blocks.forEach((block, index) => {
        const number = String(index + 1).padStart(SECTION_NUMBER_DIGITS, '0');
        const key = block.key.replace(/[^a-zA-Z0-9_-]+/g, '-');
        const file = path.join(outDir, `${slugOf(page)}-${width}-${number}-${key}.jpg`);
        fs.writeFileSync(file, block.jpg);
        files.push({ width, file, label: block.label, height: block.h });
      });
    }
    return { exitCode: 0, page, files, warnings };
  } finally {
    await cleanup.run();
  }
}
