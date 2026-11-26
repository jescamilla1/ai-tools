// Reviewing one page at one width: capture both versions, compare them, and shape the
// result into what the report page reads.
import { snapWithBehaviour, pageChecksFile } from '../behaviour.mjs';
import { failedToLoad, loadFailure } from '../snap.mjs';
import { readSnap } from '../baseline.mjs';
import { diffBlocks, diffLandmarks, classifyProblems, markNewContrast } from '../compare.mjs';
import { findUnstableKeys } from '../stability.mjs';
import { captureName } from '../names.mjs';

// The report lists at most this many style differences per page and width; the rest are
// only counted. A site-wide restyle can change thousands.
const MAX_STYLE_CHANGES_LISTED = 80;

/**
 * @typedef {object} ReviewContext
 * @property {object} config
 * @property {Browser} browser
 * @property {object} plan        From planReview.
 * @property {object} images      Image store for the report's captures.
 * @property {string | null} mutation  Script that simulates a change in the current version.
 */

/** The earlier version of a page: captured live, or read from the saved baseline. */
async function captureBefore(context, page, width, checksFile) {
  const { config, browser, plan } = context;
  if (plan.beforeOrigin) return snapWithBehaviour(browser, { origin: plan.beforeOrigin, page, width }, checksFile);
  return readSnap(config, page, width);
}

/** A section of the report: its captures are saved as images, subject to the image store's limits. */
function reportSection(section, unstable, images, page, width) {
  const side = (block, name) => {
    if (!block) return null;
    const img = images.save(`${captureName(page, width, section.key)}-${name}.jpg`, block.jpg);
    return img ? { h: block.h, img } : { h: block.h, skipped: true };
  };
  return {
    key: section.key,
    label: section.label,
    state: unstable.has(section.key) ? 'unstable' : section.state,
    pct: section.pct,
    before: side(section.before, 'before'),
    after: side(section.after, 'after'),
  };
}

function warningsFor(before, after) {
  const earlier = (before ? before.warnings || [] : []).filter(text => !after.warnings.includes(text));
  return [...after.warnings, ...earlier.map(text => `Earlier version: ${text}`)];
}

/**
 * Review one page at one width.
 *
 * @param {ReviewContext} context
 * @returns {Promise<{ viewport: object, title: string, noEarlierVersion: boolean }>}
 *   `viewport` is the report's record for this width. When the current version did not
 *   load it is `{ w, missing: true, status, error }`.
 */
export async function reviewViewport(context, page, width) {
  const { browser, plan, images, mutation } = context;
  const checksFile = pageChecksFile(context.config, page);
  const before = await captureBefore(context, page, width, checksFile);
  const request = { origin: plan.afterOrigin, page, width, mutation };
  const after = await snapWithBehaviour(browser, request, checksFile);

  if (failedToLoad(after)) {
    return { viewport: { w: width, missing: true, status: after.status, error: loadFailure(after) }, title: '', noEarlierVersion: false };
  }
  // A page the earlier version did not have answers 404 or nothing there.
  const noEarlierVersion = !before || failedToLoad(before);
  const earlier = noEarlierVersion ? null : before;

  const { sections: changed, unchanged } = diffBlocks(earlier ? earlier.blocks : [], after.blocks);
  const unstable = await findUnstableKeys(browser, request, changed, after);
  const styles = diffLandmarks(earlier && earlier.measured && earlier.measured.landmarks, after.measured && after.measured.landmarks);
  const contrast = after.measured ? after.measured.contrast : { textNodes: 0, failing: [] };

  const viewport = {
    w: width,
    height: { before: earlier && earlier.measured ? earlier.measured.height : null, after: after.measured ? after.measured.height : null },
    sections: changed.map(section => reportSection(section, unstable, images, page, width)),
    unchanged,
    styleChanges: styles.changes.slice(0, MAX_STYLE_CHANGES_LISTED),
    styleChangeCount: styles.changes.length,
    added: styles.added,
    removed: styles.removed,
    behaviour: after.behaviour,
    contrast: { textNodes: contrast.textNodes, failing: markNewContrast(contrast.failing, earlier && earlier.measured && earlier.measured.contrast.failing) },
    problems: classifyProblems(after, earlier),
    warnings: warningsFor(earlier, after),
  };
  return { viewport, title: after.measured ? after.measured.title : '', noEarlierVersion };
}
