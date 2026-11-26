// Find elements and act on them with real mouse and keyboard input.

const FIND_ATTEMPTS = 40;
const FIND_RETRY_MS = 200;
const MOVE_STEP_MS = 25;
const KEY_DELAY_MS = 70;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * In-page function that resolves a target to an element.
 * A target is a CSS selector, or `{ text, within? }` to match by the words on a control.
 * Text targets try controls before headings, so a link inside a heading wins over the
 * heading around it (clicking the heading's centre can miss the link).
 */
const FIND_IN_PAGE = `(target) => {
  const visible = el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  if (typeof target === 'string') return [...document.querySelectorAll(target)].find(visible) || null;

  const wanted = target.text.toLowerCase();
  const textOf = el => (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().toLowerCase();
  const groups = target.within
    ? [target.within]
    : ['a, button, [role=button], [role=tab], summary, input, select, textarea', 'label, h1, h2, h3, h4, th, caption, legend'];
  for (const selector of groups) {
    const candidates = [...document.querySelectorAll(selector)].filter(visible);
    const match = candidates.find(el => textOf(el) === wanted) || candidates.find(el => textOf(el).includes(wanted));
    if (match) return match;
  }
  return null;
}`;

/** How a target reads in a message: the selector, or the quoted text. */
export function describeTarget(target) {
  return typeof target === 'string' ? target : `"${target.text}"`;
}

/**
 * Find a target, waiting for it to appear, and optionally scroll it into view.
 * @param {string | { text: string, within?: string }} target
 * @param {{ scroll?: boolean, wait?: boolean }} options
 *   `scroll` (default true) scrolls smoothly until the element is clear of the top and
 *   bottom edges. `wait` (default true) retries for a few seconds before giving up.
 * @returns {Promise<{ x: number, y: number, w: number, h: number } | null>} Its box in the window, or null.
 */
export async function locate(session, target, { scroll = true, wait = true } = {}) {
  const isSelector = typeof target === 'string' && target.trim() !== '';
  const isText = target && typeof target === 'object' && typeof target.text === 'string';
  if (!isSelector && !isText) throw new Error('A target must be a CSS selector or { "text": "..." }, got ' + JSON.stringify(target));
  const attempts = wait ? FIND_ATTEMPTS : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const json = await session.evaluate(`(async () => {
      const el = (${FIND_IN_PAGE})(${JSON.stringify(target)});
      if (!el) return null;
      const inView = () => {
        const box = el.getBoundingClientRect();
        return box.top >= 70 && box.bottom <= innerHeight - 40;
      };
      if (${Boolean(scroll)} && !inView()) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // Smooth scrolling has no "finished" event: wait until the element stops moving.
        // Its own position is watched, not the window's, so scrolling inside a panel counts too.
        let last = null, still = 0;
        for (let i = 0; i < 60 && still < 4; i++) {
          await new Promise(r => setTimeout(r, 60));
          const top = el.getBoundingClientRect().top;
          still = top === last ? still + 1 : 0;
          last = top;
        }
      }
      const box = el.getBoundingClientRect();
      return JSON.stringify({ x: box.left, y: box.top, w: box.width, h: box.height });
    })()`);
    if (json) return JSON.parse(json);
    if (attempt < attempts - 1) await sleep(FIND_RETRY_MS);
  }
  return null;
}

/**
 * A mouse pointer that remembers where it is.
 * @param {{ x: number, y: number }} start
 * @param {(position: { x: number, y: number }) => void} onMove Called for every movement, for recording.
 */
export function createPointer(session, start, onMove = () => {}) {
  const position = { ...start };
  const dispatch = (type, extra = {}) =>
    session.send('Input.dispatchMouseEvent', { type, x: position.x, y: position.y, button: 'none', ...extra });

  return {
    get x() { return position.x; },
    get y() { return position.y; },

    /** Place the pointer without animating, so the page knows where it is. */
    async place() {
      await dispatch('mouseMoved');
      onMove({ ...position });
    },

    /**
     * Glide to a point, easing out, so hover states show and a viewer can follow it.
     * A duration of 0 jumps there in one move.
     */
    async moveTo(x, y, durationMs = 650) {
      const from = { ...position };
      const steps = durationMs > 0 ? Math.max(8, Math.round(durationMs / MOVE_STEP_MS)) : 1;
      for (let i = 1; i <= steps; i++) {
        const progress = i / steps;
        const eased = 1 - Math.pow(1 - progress, 3);
        position.x = from.x + (x - from.x) * eased;
        position.y = from.y + (y - from.y) * eased;
        await dispatch('mouseMoved');
        onMove({ ...position });
        if (durationMs > 0) await sleep(durationMs / steps);
      }
    },

    async click() {
      await dispatch('mousePressed', { button: 'left', clickCount: 1 });
      await sleep(60);
      await dispatch('mouseReleased', { button: 'left', clickCount: 1 });
    },
  };
}

/** Replace the focused field's content and type into it, one character at a time. */
export async function typeText(session, text, { pressEnter = false } = {}) {
  await session.evaluate(`document.activeElement && document.activeElement.select && document.activeElement.select(); true`);
  for (const character of String(text)) {
    await session.send('Input.insertText', { text: character });
    await sleep(KEY_DELAY_MS);
  }
  if (!pressEnter) return;
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await session.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter });
  await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
}
