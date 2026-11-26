// snapshot: save the current site as the baseline that later reviews compare against.
import { writeStamp } from '../../core/project.mjs';
import { openCaptureBrowser, failedToLoad, loadFailure } from '../snap.mjs';
import { snapWithBehaviour, pageChecksFile } from '../behaviour.mjs';
import { sitePages, openSite, fingerprintOf } from '../site.mjs';
import { beginBaseline, readMeta } from '../baseline.mjs';

/** A partial snapshot adds to the saved baseline, so it has to cut pages the same way. */
function assertSameScope(saved, requested) {
  if (!saved || (saved.scope || null) === (requested || null)) return;
  const was = saved.scope ? `"${saved.scope}"` : 'whole pages';
  const now = requested ? `"${requested}"` : 'whole pages';
  throw new Error(`The saved baseline is for ${was}, but this snapshot is for ${now}. Take a full snapshot (without --pages) to change the scope.`);
}

/**
 * Capture every page at every width into the baseline.
 * Nothing is replaced unless at least one page was captured and the run finished.
 *
 * @param {{ config: object, headers: object, cleanup: object, log: (line: string) => void }} context
 * @param {{ pages?: string[] | null, scope?: string }} options With `pages`, only those pages are
 *   re-captured and the rest of the baseline is kept.
 * @returns {Promise<{ exitCode: 0 | 1, pages: string[], captures: number, widths: number[], remote: boolean,
 *   origin: string, failed: Array<{ page: string, reason: string }>, warnings: object[] }>}
 *   Exit code 1 when some page could not be captured. Throws when none could.
 */
export async function snapshotCommand(context, options) {
  const { config, headers, cleanup } = context;
  const partial = Boolean(options.pages);
  const scope = options.scope ?? config.scope ?? null;
  // A full snapshot replaces the baseline, so an old or unreadable one does not matter.
  const saved = partial ? readMeta(config) : null;
  assertSameScope(saved, scope);

  const site = await openSite(config);
  cleanup.add(site.close);
  const wanted = options.pages || await sitePages(config, { headers });
  const browser = await openCaptureBrowser({ init: config.init, scope, headers, ignore: config.ignore, phoneUserAgent: config.phoneUserAgent });
  cleanup.add(browser.close);
  const staging = beginBaseline(config, { keepExisting: partial });
  cleanup.add(staging.discard);

  try {
    const captured = await captureAll(browser, staging, { config, origin: site.origin, pages: wanted });
    if (!captured.saved.length) {
      throw new Error(`No page could be captured, so the baseline was not changed. ${captured.failed.map(item => item.reason).slice(0, 3).join(' ')}`);
    }
    const remote = Boolean(config.target.url);
    const pages = partial && saved ? [...new Set([...saved.pages, ...captured.saved])] : captured.saved;
    staging.commit({
      taken: new Date().toISOString(),
      origin: site.origin,
      fingerprint: remote ? await fingerprintOf(site.origin, headers) : null,
      pages,
      widths: config.widths,
      scope,
    });
    writeStamp(config, 'snapshot');
    return {
      exitCode: captured.failed.length ? 1 : 0,
      pages: captured.saved, captures: captured.captures, widths: config.widths, remote, origin: site.origin,
      failed: captured.failed, warnings: captured.warnings,
    };
  } finally {
    await cleanup.run();
  }
}

/** Capture each page at each width. A page that does not load is skipped and listed. */
async function captureAll(browser, staging, { config, origin, pages }) {
  const saved = [];
  const failed = [];
  const warnings = [];
  let captures = 0;
  for (const page of pages) {
    const snaps = [];
    for (const width of config.widths) {
      const snap = await snapWithBehaviour(browser, { origin, page, width }, pageChecksFile(config, page));
      if (failedToLoad(snap)) {
        failed.push({ page, reason: loadFailure(snap) });
        break;
      }
      snaps.push(snap);
    }
    // A page is saved whole or not at all, so a baseline never holds a page at one width only.
    if (snaps.length < config.widths.length) continue;
    for (const snap of snaps) {
      staging.save(snap);
      captures++;
      for (const text of snap.warnings) warnings.push({ page, width: snap.width, text });
    }
    saved.push(page);
  }
  return { saved, failed, warnings, captures };
}
