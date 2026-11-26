// Capture one page, at one width, from one origin. Everything else in page-review composes this.
import { openBrowser, NAVIGATION_FAILED, PAGE_SCRIPT_FAILED } from '../core/browser.mjs';
import { watchProblems } from '../core/problems.mjs';
import { hashOf } from '../core/image.mjs';
import {
  setViewport, setReducedMotion, addInitScript, setExtraHeaders, navigate, settle, hide, rememberWidth,
} from '../core/page.mjs';
import { blockFinderScript, listBlocks, screenshot, reportScale } from '../core/capture.mjs';
import { runProbe } from './probes.mjs';

// How long a change made by the --mutate script gets to take effect before the page is captured.
const MUTATION_SETTLE_MS = 400;
// The only page that is expected to answer 404.
const NOT_FOUND_PAGE = '/404.html';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Failures with a page-level code are reported against that page. Any other error
// (the browser died, a command timed out) ends the run.
const hasCode = (error, code) => Boolean(error) && error.code === code;

/**
 * Open a browser set up for capturing: request headers, the project's init script, and the
 * block finder that divides pages into sections.
 *
 * @param {{ init?: string, scope?: string | null, headers?: object, ignore?: string[], phoneUserAgent?: boolean }} options
 * @returns {Promise<Browser>}
 *
 * @typedef {object} Browser
 * @property {object} session   The core/browser session.
 * @property {object} problems  The core/problems watcher.
 * @property {string[]} ignore  Selectors removed from every page before capture.
 * @property {boolean} phoneUserAgent
 * @property {() => Promise<void>} close
 */
export async function openCaptureBrowser({ init = '', scope = null, headers = {}, ignore = [], phoneUserAgent = true } = {}) {
  const session = await openBrowser();
  try {
    await setExtraHeaders(session, headers);
    // Separate scripts: a failure in the project's snippet must not stop the block finder from loading.
    if (init) await addInitScript(session, init);
    await addInitScript(session, blockFinderScript(scope));
    const problems = await watchProblems(session);
    return { session, problems, ignore, phoneUserAgent, close: () => session.close() };
  } catch (error) {
    await session.close();
    throw error;
  }
}

/** Is this the one page that is allowed to answer 404? */
export function isExpectedNotFound(page) {
  return page === NOT_FOUND_PAGE;
}

/** True when a capture did not get a usable page: no response, or an error status. */
export function failedToLoad(snap) {
  return !snap.loaded || (snap.status >= 400 && !isExpectedNotFound(snap.page));
}

/** A sentence saying why a page did not load, for a person to read. */
export function loadFailure(snap) {
  if (snap.error) return snap.error;
  return snap.status ? `${snap.page} returned ${snap.status}.` : `${snap.page} gave no response.`;
}

/**
 * Open a page at a width and bring it to rest: reduced motion, lazy images loaded, ignored
 * elements hidden, and the --mutate script applied if there is one.
 *
 * @param {Browser} browser
 * @param {{ origin: string, page: string, width: number, mutation?: string | null, reducedMotion?: boolean }} request
 * @returns {Promise<{ loaded: boolean, status: number, error: string | null, warnings: string[] }>}
 *   A page that fails to open is reported, not thrown.
 */
export async function loadPage(browser, { origin, page, width, mutation = null, reducedMotion = true }) {
  const { session, problems, ignore, phoneUserAgent } = browser;
  await setViewport(session, { width, phoneUserAgent });
  await setReducedMotion(session, reducedMotion);
  problems.clear();

  let status;
  try {
    ({ status } = await navigate(session, origin + page));
  } catch (error) {
    if (!hasCode(error, NAVIGATION_FAILED)) throw error;
    return { loaded: false, status: 0, error: error.message, warnings: [] };
  }
  await rememberWidth(session, width);
  await hide(session, ignore);
  await settle(session);
  // Content that arrives while settling may match too.
  await hide(session, ignore);

  const warnings = mutation ? await applyMutation(session, mutation) : [];
  return { loaded: status > 0, status, error: null, warnings };
}

async function applyMutation(session, mutation) {
  try {
    await session.evaluate(`(async () => {${mutation}})()`);
  } catch (error) {
    if (!hasCode(error, PAGE_SCRIPT_FAILED)) throw error;
    return [`--mutate script failed: ${error.message.replace(/^Page script failed:\s*/, '')}`];
  }
  await sleep(MUTATION_SETTLE_MS);
  return [];
}

/**
 * Capture a page.
 *
 * @param {Browser} browser
 * @param {{ origin: string, page: string, width: number, mutation?: string | null,
 *           png?: boolean, jpeg?: boolean, measure?: boolean }} request
 *   `png` keeps lossless captures for comparing; `jpeg` keeps report-sized ones; `measure`
 *   runs the review probe (overflow, contrast, styles).
 * @returns {Promise<Snap>}
 *
 * @typedef {object} Snap
 * @property {string} page
 * @property {number} width
 * @property {number} status    HTTP status of the page, 0 if none arrived.
 * @property {boolean} loaded   False when the page could not be opened.
 * @property {string | null} error
 * @property {Array<{ key: string, label: string, y: number, h: number, hash: string | null, png?: Buffer, jpg?: Buffer }>} blocks
 * @property {object | null} measured  Result of the review probe, or null if it did not run or failed.
 * @property {string[]} errors  Console errors and uncaught exceptions.
 * @property {string[]} failed  Requests that failed, as "404 /path".
 * @property {number} requests
 * @property {string[]} warnings  Things that limit what this capture can say.
 */
export async function snapPage(browser, request) {
  const { origin, page, width, png = true, jpeg = true, measure = true } = request;
  const load = await loadPage(browser, request);
  const snap = {
    page, width, origin,
    status: load.status, loaded: load.loaded, error: load.error,
    blocks: [], measured: null, errors: [], failed: [], requests: 0,
    warnings: load.warnings,
  };
  if (!load.loaded) return snap;

  snap.blocks = await captureBlocks(browser.session, width, { png, jpeg }, snap.warnings);
  if (!snap.blocks.length) snap.warnings.push('No sections were found on this page, so nothing could be compared.');
  if (measure) snap.measured = await measurePage(browser.session, snap.warnings);
  Object.assign(snap, browser.problems.read());
  return snap;
}

async function captureBlocks(session, width, { png, jpeg }, warnings) {
  let listed;
  try {
    listed = await listBlocks(session);
  } catch (error) {
    if (!hasCode(error, PAGE_SCRIPT_FAILED)) throw error;
    warnings.push(`The page could not be divided into sections: ${error.message}`);
    return [];
  }
  const blocks = [];
  for (const block of listed) {
    const area = { y: block.y, width, height: block.h };
    const captured = { ...block, hash: null };
    if (png) {
      captured.png = await screenshot(session, area, 'png');
      captured.hash = hashOf(captured.png);
    }
    if (jpeg) captured.jpg = await screenshot(session, { ...area, scale: reportScale(width) }, 'jpeg');
    blocks.push(captured);
  }
  return blocks;
}

async function measurePage(session, warnings) {
  try {
    return await runProbe(session, 'review-probe');
  } catch (error) {
    if (!hasCode(error, PAGE_SCRIPT_FAILED)) throw error;
    warnings.push(`The page could not be measured: ${error.message}`);
    return null;
  }
}
