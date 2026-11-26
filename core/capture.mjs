// Screenshots, and dividing a page into the blocks that get captured one by one.
import { PHONE_MAX_WIDTH } from './page.mjs';

// Chrome renders a single capture much taller than this slowly, and the result is unreadable.
export const MAX_CAPTURE_HEIGHT = 5000;
// A block taller than BAND_THRESHOLD is cut into bands of BAND_HEIGHT, so a change is
// narrowed to part of it and no single image is too long to look at.
const BAND_THRESHOLD = 3000;
const BAND_HEIGHT = 1500;
// A block taller than this with several children is replaced by its children.
const SPLIT_THRESHOLD = 2400;
const JPEG_QUALITY = 74;

/** Phone captures are taken at double density so text stays legible in a report. */
export function reportScale(width) {
  return width < PHONE_MAX_WIDTH ? 2 : 1;
}

/**
 * Capture a rectangle of the page, including parts outside the visible window.
 * @param {object} clip { x?, y, width, height, scale? } in page pixels
 * @param {'png' | 'jpeg'} format PNG for exact comparison, JPEG for reports.
 * @returns {Promise<Buffer>}
 */
export async function screenshot(session, { x = 0, y, width, height, scale = 1 }, format = 'jpeg') {
  const reply = await session.send('Page.captureScreenshot', {
    format,
    ...(format === 'jpeg' ? { quality: JPEG_QUALITY } : {}),
    captureBeyondViewport: true,
    clip: { x, y, width, height: Math.max(1, Math.min(height, MAX_CAPTURE_HEIGHT)), scale },
  });
  return Buffer.from(reply.data, 'base64');
}

/** Capture the visible window as it is. */
export async function screenshotViewport(session, quality = 80) {
  const reply = await session.send('Page.captureScreenshot', { format: 'jpeg', quality });
  return Buffer.from(reply.data, 'base64');
}

/**
 * JavaScript that defines `window.__blocks()`, which returns the page's blocks as
 * `[{ el, key }]`. Install it with `addInitScript` so it exists on every page.
 *
 * With a scope selector, the blocks are the visible elements matching it.
 * Otherwise they are the page's landmarks: header, each child of main, footer.
 * A page without landmarks is walked down from <body> until it splits into several
 * blocks, and any very tall block is replaced by its children.
 *
 * Keys come from the element's id, or its tag name with a counter. A block without an
 * id is therefore keyed by position: inserting a block above it shifts the keys.
 */
export function blockFinderScript(scope = null) {
  return `
window.__scope = ${JSON.stringify(scope)};
window.__blocks = () => {
  const skipped = ['SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK'];
  const visible = el => {
    const box = el.getBoundingClientRect();
    return box.height > 4 && box.width > 0 && !skipped.includes(el.tagName)
      && getComputedStyle(el).position !== 'fixed';
  };
  const children = el => [...el.children].filter(visible);

  let list;
  if (window.__scope) {
    list = [...document.querySelectorAll(window.__scope)].filter(visible);
  } else {
    const landmarks = [...document.querySelectorAll('header, main > *, body > section, body > article, footer')].filter(visible);
    list = landmarks.filter(el => !landmarks.some(other => other !== el && other.contains(el)));
    if (list.length < 2) {
      list = [document.body];
      for (let depth = 0; depth < 6 && list.length === 1; depth++) {
        const inner = children(list[0]);
        if (!inner.length) break;
        list = inner;
      }
    }
    for (let pass = 0; pass < 3; pass++) {
      list = list.flatMap(el => {
        const inner = children(el);
        return el.getBoundingClientRect().height > ${SPLIT_THRESHOLD} && inner.length > 1 ? inner : [el];
      });
    }
  }

  const seen = {};
  return list.map(el => {
    let key = (el.id || el.tagName.toLowerCase()).replace(/[^a-zA-Z0-9_-]+/g, '-');
    seen[key] = (seen[key] || 0) + 1;
    if (seen[key] > 1) key += '-' + seen[key];
    return { el, key };
  });
};`;
}

/**
 * The page's blocks with their position, ready to capture.
 * @returns {Promise<Array<{ key: string, label: string, y: number, h: number }>>}
 *   `label` is the block's first heading, or its key.
 */
export async function listBlocks(session) {
  const json = await session.evaluate(`JSON.stringify(window.__blocks().map(block => {
    const box = block.el.getBoundingClientRect();
    const heading = block.el.querySelector('h1, h2');
    return {
      key: block.key,
      label: (heading ? heading.textContent : block.key).trim().replace(/\\s+/g, ' ').slice(0, 60),
      y: Math.max(0, Math.round(box.top + scrollY)),
      h: Math.round(box.height),
    };
  }))`);
  return JSON.parse(json || '[]').flatMap(splitIntoBands);
}

function splitIntoBands(block) {
  if (block.h <= BAND_THRESHOLD) return [block];
  const count = Math.ceil(block.h / BAND_HEIGHT);
  return Array.from({ length: count }, (_, i) => ({
    key: `${block.key}@${i + 1}`,
    label: `${block.label} (part ${i + 1})`,
    y: block.y + i * BAND_HEIGHT,
    h: Math.min(BAND_HEIGHT, block.h - i * BAND_HEIGHT),
  }));
}
