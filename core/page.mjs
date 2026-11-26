// Control the page a Session is attached to: size, motion, navigation, settling.
import { failure, NAVIGATION_FAILED } from './browser.mjs';

// Below this width a viewport is treated as a phone.
export const PHONE_MAX_WIDTH = 500;
const PHONE_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const LOAD_TIMEOUT_MS = 30_000;
const MAX_SETTLE_SCROLL = 40_000;
const AFTER_LOAD_PAUSE_MS = 350;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Typical screen height for a viewport of this width. */
export function defaultHeight(width) {
  if (width < PHONE_MAX_WIDTH) return 812;
  if (width < 1000) return 1024;
  return 800;
}

/**
 * Set the viewport. Phone widths also send a phone user agent by default, because some
 * sites choose their mobile layout from the user agent and ignore the width.
 */
export async function setViewport(session, { width, height = defaultHeight(width), phoneUserAgent = true }) {
  const phone = width < PHONE_MAX_WIDTH;
  // An empty string removes any earlier override.
  await session.send('Emulation.setUserAgentOverride', { userAgent: phone && phoneUserAgent ? PHONE_USER_AGENT : '' });
  await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
}

/** Ask pages to hold still (`prefers-reduced-motion: reduce`), so two captures rest in the same state. */
export function setReducedMotion(session, reduced) {
  return session.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }],
  });
}

/**
 * Run JavaScript in every page before the page's own scripts. A runtime failure in it
 * never breaks the page. A syntax error is reported here, because inside the page it
 * would stop the whole snippet from running without any message.
 */
export function addInitScript(session, source) {
  try {
    new Function(source);
  } catch (error) {
    throw new Error('The init script does not parse: ' + error.message);
  }
  // On its own lines, so a trailing // comment in the snippet cannot swallow the catch.
  return session.send('Page.addScriptToEvaluateOnNewDocument', { source: `try {
${source}
} catch (e) {}` });
}

/** Send extra request headers on every request, for sites behind a login. */
export async function setExtraHeaders(session, headers) {
  if (!headers || !Object.keys(headers).length) return;
  await session.send('Network.enable');
  await session.send('Network.setExtraHTTPHeaders', { headers });
}

/**
 * Go to a URL and wait for its load event.
 * @returns {Promise<{ status: number }>} HTTP status of the document, or 0 if none was seen.
 */
export async function navigate(session, url) {
  let loaded = false;
  let status = 0;
  await session.send('Network.enable');
  const stop = session.on(event => {
    if (event.method === 'Page.loadEventFired') loaded = true;
    if (event.method === 'Network.responseReceived' && event.params.type === 'Document' && !status) {
      status = event.params.response.status;
    }
  });
  try {
    const reply = await session.send('Page.navigate', { url });
    if (reply.errorText) throw failure(NAVIGATION_FAILED, `Could not open ${url}: ${reply.errorText}`);
    const deadline = Date.now() + LOAD_TIMEOUT_MS;
    while (!loaded && Date.now() < deadline) await sleep(50);
    // Scripts that run on load (reveals, counters) need a moment to finish.
    await sleep(AFTER_LOAD_PAUSE_MS);
  } finally {
    stop();
  }
  return { status };
}

const NAVIGATION_START_GRACE_MS = 900;
const NAVIGATION_TIMEOUT_MS = 15_000;
const AFTER_NAVIGATION_PAUSE_MS = 500;

/**
 * Notice when an action (a click, a key press) makes the page navigate.
 * Call `mark()` before the action and `settle(mark)` after it.
 *
 * It listens for the start of a navigation, which Chrome reports as soon as the
 * request is made. Waiting for the new page to commit instead would miss a slow server.
 */
export async function watchNavigation(session) {
  const tree = await session.send('Page.getFrameTree');
  const mainFrame = tree.frameTree.frame.id;
  let started = 0, loaded = 0, inPage = 0;
  const stop = session.on(({ method, params }) => {
    if (method === 'Page.frameStartedLoading' && params.frameId === mainFrame) started++;
    if (method === 'Page.loadEventFired') loaded++;
    if (method === 'Page.navigatedWithinDocument' && params.frameId === mainFrame) inPage++;
  });
  return {
    mark: () => ({ started, loaded, inPage }),
    /** @returns {Promise<'none' | 'loaded' | 'in-page' | 'timeout'>} What happened since the mark. */
    async settle(mark) {
      const graceEnds = Date.now() + NAVIGATION_START_GRACE_MS;
      while (Date.now() < graceEnds && started === mark.started && inPage === mark.inPage) await sleep(50);
      if (started === mark.started) return inPage === mark.inPage ? 'none' : 'in-page';
      // A link to another part of the same page also reports a load starting, but it
      // ends with an in-page navigation and never fires a load event.
      const deadline = Date.now() + NAVIGATION_TIMEOUT_MS;
      while (loaded === mark.loaded && inPage === mark.inPage && Date.now() < deadline) await sleep(50);
      if (loaded !== mark.loaded) {
        await sleep(AFTER_NAVIGATION_PAUSE_MS);
        return 'loaded';
      }
      return inPage !== mark.inPage ? 'in-page' : 'timeout';
    },
    stop,
  };
}

/**
 * Bring a page to its resting state before capturing it: load lazy images, scroll through
 * once so scroll-triggered content appears, then return to the top.
 * Without this, content below the fold is blank in a capture taken straight after load.
 */
export function settle(session) {
  return session.evaluate(`(async () => {
    const pause = ms => new Promise(r => setTimeout(r, ms));
    document.querySelectorAll('img[loading=lazy]').forEach(img => { img.loading = 'eager'; });
    // Capped, because an infinite-scroll page keeps growing as it is scrolled.
    for (let y = 0; y < Math.min(document.documentElement.scrollHeight, ${MAX_SETTLE_SCROLL}); y += 600) {
      scrollTo(0, y);
      await pause(35);
    }
    await Promise.all([...document.images].map(img => img.complete ? null : new Promise(done => {
      img.onload = img.onerror = done;
      setTimeout(done, 3000);
    })));
    scrollTo(0, 0);
    await pause(250);
    return true;
  })()`);
}

/**
 * Remove elements from layout, for content that differs on every visit (ads, rotating
 * banners, timestamps). Set through the style object, which a strict content security
 * policy still allows where an injected <style> would be blocked.
 */
export function hide(session, selectors) {
  if (!selectors || !selectors.length) return Promise.resolve();
  return session.evaluate(`document.querySelectorAll(${JSON.stringify(selectors.join(','))})
    .forEach(el => el.style.setProperty('display', 'none', 'important')); true`);
}

/**
 * Record the width that was asked for where page scripts can read it (`window.__w`).
 * On a phone viewport Chrome widens `innerWidth` to fit overflowing content, so an
 * overflow check that compares against `innerWidth` never fires.
 */
export function rememberWidth(session, width) {
  return session.evaluate(`window.__w = ${Number(width)}; true`);
}
