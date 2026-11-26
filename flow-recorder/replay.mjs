// Replay a plan in the browser: find each target, act on it, check what should be true.
// Recording is not done here. A caller that wants a video listens through `hooks`.
import fs from 'node:fs';
import path from 'node:path';
import { navigate, watchNavigation } from '../core/page.mjs';
import { watchProblems } from '../core/problems.mjs';
import { screenshotViewport } from '../core/capture.mjs';
import { createPointer, locate, typeText, describeTarget } from '../core/pointer.mjs';
import { actionOf } from './plan.mjs';

/** Timing for a replay meant to be watched. Unpaced replays skip all of it. */
export const PACE = {
  captionLeadMs: 700,   // caption is on screen this long before anything moves
  pointerMoveMs: 650,
  hoverPauseMs: 350,    // pointer rests on the target before clicking
  focusPauseMs: 200,    // a field needs a moment to take focus before typing
  afterActionMs: 900,   // lets a click's effect show
  afterStepMs: 600,
  minHoldMs: 2200,      // shortest time a caption stays up
  msPerWord: 380,       // reading time added per word of caption
  failHoldMs: 2600,     // how long the failure message stays on screen
  ringSeconds: 1.1,
  scrollRingSeconds: 1.4,
};
const UNPACED_AFTER_STEP_MS = 150;
const EXPECT_ATTEMPTS = 20;
const EXPECT_RETRY_MS = 150;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Replay every step of a plan, stopping at the first one that fails.
 *
 * @param {import('../core/browser.mjs').Session} session
 * @param {import('./plan.mjs').Plan} plan
 * @param {object} options
 * @param {string} options.baseUrl   Site address the plan's paths are added to.
 * @param {boolean} [options.paced]  true to move at a pace a viewer can follow.
 * @param {string} [options.stillsDir] Folder for one screenshot per step; omit for none.
 * @param {Hooks} [options.hooks]
 * @returns {Promise<Result>}
 *
 * @typedef {object} Hooks  Called as the replay proceeds, for recording a video.
 * @property {(n: number, caption: string) => void} [onStepStart]
 * @property {(n: number) => void} [onStepEnd]
 * @property {(position: {x: number, y: number}) => void} [onPointerMove]
 * @property {(position: {x: number, y: number}) => void} [onClick]
 * @property {(box: {x: number, y: number, w: number, h: number}, seconds: number) => void} [onRing]
 * @property {(message: string) => void} [onFail]
 *
 * @typedef {object} Result
 * @property {boolean} passed
 * @property {string | null} failure       Why it stopped, in words a person can act on.
 * @property {'target' | 'expect' | 'load' | 'error' | null} failureKind
 *   What kind of stop it was: a target could not be found, an expectation did not hold,
 *   a page did not load, or something threw. Lets a caller tell "the page behaved wrongly"
 *   (expect) from "the steps could not be followed" (the others).
 * @property {StepResult[]} steps          One per step that was attempted.
 * @property {number} stepsTotal
 * @property {{ step: number, text: string }[]} problems  Console errors and failed requests.
 *
 * @typedef {object} StepResult
 * @property {number} n
 * @property {string} say
 * @property {string} page      Path of the page when the step ended.
 * @property {boolean} failed
 * @property {string} [img]     Screenshot file name, when stills were requested.
 */
export async function runPlan(session, plan, { baseUrl, paced = false, stillsDir = null, hooks = {} }) {
  const { width, height } = plan.viewport;
  const pointer = createPointer(session, { x: width / 2, y: height / 2 }, position => hooks.onPointerMove?.(position));
  const navigation = await watchNavigation(session);
  const watcher = await watchProblems(session);
  const context = { session, pointer, navigation, paced, hooks };

  const steps = [];
  const problems = [];
  let failure = null;
  let failureKind = null;

  try {
    await navigate(session, baseUrl + plan.start);
    await pointer.place();

    for (const [index, step] of plan.steps.entries()) {
      const n = index + 1;
      const startedAt = Date.now();
      hooks.onStepStart?.(n, step.say || '');

      try {
        const stopped = await runStep(context, step, n);
        failure = stopped ? stopped.message : null;
        failureKind = stopped ? stopped.kind : null;
      } catch (error) {
        // A bad selector or a script error in the page: report it as this step's failure.
        failure = `Step ${n}: ${error.message}`;
        failureKind = 'error';
      }
      if (!failure && paced) await holdForReading(step, startedAt);

      for (const text of newProblems(watcher, problems)) problems.push({ step: n, text });

      const page = await session.evaluate('location.pathname');
      const result = { n, say: step.say || '', page, failed: Boolean(failure) };
      if (stillsDir) result.img = await saveStill(session, stillsDir, n);
      steps.push(result);
      hooks.onStepEnd?.(n);

      if (failure) {
        hooks.onFail?.(failure);
        if (paced) await sleep(PACE.failHoldMs);
        break;
      }
    }
  } finally {
    navigation.stop();
    watcher.stop();
  }

  return { passed: !failure, failure, failureKind, steps, stepsTotal: plan.steps.length, problems };
}

/** Carry out one step. @returns {Promise<{ kind: string, message: string } | null>} Why it stopped, or null. */
async function runStep({ session, pointer, navigation, paced, hooks }, step, n) {
  if (step.say && paced) await sleep(PACE.captionLeadMs);

  const action = actionOf(step);
  if (action) {
    const box = await locate(session, action.target);
    if (!box) {
      const page = await session.evaluate('location.pathname');
      return { kind: 'target', message: `Step ${n}: could not find ${describeTarget(action.target)} on ${page}` };
    }

    if (action.kind === 'scroll') {
      hooks.onRing?.(box, PACE.scrollRingSeconds);
    } else {
      await pointer.moveTo(box.x + box.w / 2, box.y + box.h / 2, paced ? PACE.pointerMoveMs : 0);
      hooks.onRing?.(box, PACE.ringSeconds);
      if (paced) await sleep(PACE.hoverPauseMs);
    }

    if (action.kind === 'click' || action.kind === 'type') {
      const mark = navigation.mark();
      await pointer.click();
      hooks.onClick?.({ x: pointer.x, y: pointer.y });
      if (action.kind === 'type') {
        await sleep(PACE.focusPauseMs);
        await typeText(session, step.text, { pressEnter: Boolean(step.enter) });
      }
      const outcome = await navigation.settle(mark);
      if (outcome === 'timeout') return { kind: 'load', message: `Step ${n}: the next page did not finish loading` };
      if (paced) await sleep(PACE.afterActionMs);
    }
  }

  await sleep(step.wait ?? (paced ? PACE.afterStepMs : UNPACED_AFTER_STEP_MS));
  if (!step.expect) return null;
  const unmet = await checkExpect(session, step.expect, n);
  return unmet ? { kind: 'expect', message: unmet } : null;
}

/** Keep the caption up long enough to read: a floor, plus time per word. */
async function holdForReading(step, startedAt) {
  const words = (step.say || '').split(/\s+/).filter(Boolean).length;
  const hold = Math.max(PACE.minHoldMs, words * PACE.msPerWord);
  const spent = Date.now() - startedAt;
  if (spent < hold) await sleep(hold - spent);
}

function newProblems(watcher, known) {
  const { errors, failed } = watcher.read();
  const all = [...errors.map(text => 'Console error: ' + text), ...failed.map(text => 'Failed request: ' + text)];
  return all.filter(text => !known.some(problem => problem.text === text));
}

async function saveStill(session, dir, n) {
  const name = `${String(n).padStart(2, '0')}.jpg`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), await screenshotViewport(session));
  return name;
}

/**
 * Check what a step says must be true afterwards. Every condition given has to hold:
 *   { "see": target }             the element is visible
 *   { "url": "part" }             the address contains this text
 *   { "in": selector, "has": t }  that element's text or value contains t
 * Retries briefly, because the page may still be updating.
 *
 * @returns {Promise<string | null>} A failure message naming the first unmet condition, or null.
 */
export async function checkExpect(session, expect, n) {
  let unmet = null;
  for (let attempt = 0; attempt < EXPECT_ATTEMPTS; attempt++) {
    unmet = await firstUnmet(session, expect);
    if (!unmet) return null;
    await sleep(EXPECT_RETRY_MS);
  }
  return `Step ${n}: ${unmet}`;
}

async function firstUnmet(session, expect) {
  const page = await session.evaluate('location.pathname + location.search + location.hash');
  if (expect.url !== undefined && !String(page).includes(expect.url)) {
    return `expected the address to contain "${expect.url}", but the page is ${page}`;
  }
  if (expect.see !== undefined && !(await locate(session, expect.see, { scroll: false, wait: false }))) {
    return `expected to see ${describeTarget(expect.see)} on ${page}, and it was not there`;
  }
  if (expect.in !== undefined) {
    const found = await session.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(expect.in)});
      const text = el ? (el.innerText || el.value || '') : '';
      return text.toLowerCase().includes(${JSON.stringify(String(expect.has).toLowerCase())});
    })()`);
    if (!found) return `expected ${expect.in} to contain "${expect.has}", and it did not`;
  }
  return null;
}
