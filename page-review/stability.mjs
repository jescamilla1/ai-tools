// Telling a real change from content that differs on every visit (a rotating ad, a banner
// shown once, a timestamp).
import { pixelDiff } from '../core/image.mjs';
import { snapPage } from './snap.mjs';

// The current version is loaded this many more times as a fresh visitor. Two is enough to
// catch a rotation between a few variants without doubling the length of a review.
const EXTRA_LOADS = 2;

/** Forget everything a previous visit left behind: cookies, cache, local storage. */
async function becomeFreshVisitor(session, origin) {
  await session.send('Network.clearBrowserCookies');
  await session.send('Network.clearBrowserCache');
  await session.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
}

/**
 * Find which changed sections are dynamic content. The page is loaded again as a fresh
 * visitor; a section that also differs between those loads is not the change under review.
 *
 * @param {Browser} browser
 * @param {{ origin: string, page: string, width: number, mutation?: string | null }} request
 * @param {Section[]} sections Sections found to have changed.
 * @param {Snap} firstSnap The capture they were found in.
 * @returns {Promise<Set<string>>} Keys of the sections that are unstable.
 */
export async function findUnstableKeys(browser, request, sections, firstSnap) {
  const unstable = new Set();
  const candidates = sections.filter(section => section.state === 'changed').map(section => section.key);
  for (let load = 0; load < EXTRA_LOADS; load++) {
    const remaining = candidates.filter(key => !unstable.has(key));
    if (!remaining.length) break;

    await becomeFreshVisitor(browser.session, request.origin);
    const again = await snapPage(browser, { ...request, jpeg: false, measure: false });
    for (const key of remaining) {
      const first = firstSnap.blocks.find(block => block.key === key);
      const second = again.blocks.find(block => block.key === key);
      if (first && second && first.hash !== second.hash && pixelDiff(first.png, second.png).differs) unstable.add(key);
    }
  }
  return unstable;
}
