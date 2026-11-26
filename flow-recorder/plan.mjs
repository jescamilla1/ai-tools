// A plan is the list of steps a walkthrough replays. This module loads and validates one.
import fs from 'node:fs';
import path from 'node:path';

/** Step keys that perform an action. A step has at most one. */
export const ACTIONS = ['click', 'type', 'hover', 'scroll', 'show'];
const EXPECT_KEYS = ['see', 'url', 'in', 'has'];
const STEP_KEYS = [...ACTIONS, 'say', 'text', 'enter', 'wait', 'expect'];

/**
 * Read a plan file and check it, so a typo fails with a clear message before the
 * browser starts instead of passing silently as a caption-only step.
 *
 * @returns {Plan}
 * @typedef {object} Plan
 * @property {string} name
 * @property {object | null} issue  Details of the bug report a plan reproduces (used by the bug-proof tool).
 * @property {string} description Optional sentence or two shown under the title of the page.
 * @property {string} file        Absolute path of the plan file.
 * @property {string} folder      Folder holding it; a `base.dir` is relative to this.
 * @property {{ url?: string, dir?: string }} base
 * @property {string} start       Path of the first page.
 * @property {string} init        JavaScript run before each page's own scripts.
 * @property {{ width: number, height: number }} viewport
 * @property {object[]} steps
 */
export function loadPlan(file) {
  const absolute = path.resolve(file);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read the plan ${file}: ${error.message}`);
  }
  const errors = validatePlan(raw);
  if (errors.length) throw new Error(`${path.basename(file)} has problems:\n  ` + errors.join('\n  '));

  return {
    name: raw.name || path.basename(file, '.json'),
    file: absolute,
    folder: path.dirname(absolute),
    base: raw.base || { dir: '.' },
    start: raw.start || '/',
    init: raw.init || '',
    viewport: { width: raw.viewport?.width || 1280, height: raw.viewport?.height || 720 },
    siteName: raw.siteName || '',
    issue: raw.issue || null,
    description: raw.description || '',
    steps: raw.steps,
  };
}

/** @returns {string[]} One message per problem; empty when the plan is valid. */
export function validatePlan(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object') return ['The plan must be a JSON object.'];
  if (!Array.isArray(raw.steps) || !raw.steps.length) return ['"steps" must be a list with at least one step.'];

  raw.steps.forEach((step, index) => {
    const at = `Step ${index + 1}`;
    if (!step || typeof step !== 'object') { errors.push(`${at} must be an object.`); return; }

    const unknown = Object.keys(step).filter(key => !STEP_KEYS.includes(key));
    if (unknown.length) errors.push(`${at} has unknown key${unknown.length > 1 ? 's' : ''} ${unknown.map(k => `"${k}"`).join(', ')}.`);

    const actions = ACTIONS.filter(key => step[key] !== undefined);
    if (actions.length > 1) errors.push(`${at} has more than one action (${actions.join(', ')}). Split it into separate steps.`);
    if (!actions.length && !step.say) errors.push(`${at} has neither an action nor a caption.`);
    if (actions.length && !isTarget(step[actions[0]])) errors.push(`${at}: "${actions[0]}" must be a CSS selector or { "text": "..." }.`);
    if (step.type !== undefined && step.text === undefined) errors.push(`${at}: "type" needs "text" to type.`);

    if (step.expect !== undefined) {
      const expect = step.expect;
      const keys = expect && typeof expect === 'object' ? Object.keys(expect) : [];
      const bad = keys.filter(key => !EXPECT_KEYS.includes(key));
      if (!keys.length) errors.push(`${at}: "expect" must be an object with "see", "url", or "in" and "has".`);
      if (bad.length) errors.push(`${at}: "expect" has unknown key${bad.length > 1 ? 's' : ''} ${bad.map(k => `"${k}"`).join(', ')}.`);
      if ((expect?.in === undefined) !== (expect?.has === undefined)) errors.push(`${at}: "expect" needs both "in" and "has".`);
      if (expect?.see !== undefined && !isTarget(expect.see)) errors.push(`${at}: "expect.see" must be a CSS selector or { "text": "..." }.`);
    }
  });
  return errors;
}

function isTarget(value) {
  if (typeof value === 'string') return value.trim() !== '';
  return Boolean(value) && typeof value === 'object' && typeof value.text === 'string' && value.text !== '';
}

/** The step's action and target, or null for a caption-only step. */
export function actionOf(step) {
  const kind = ACTIONS.find(key => step[key] !== undefined);
  return kind ? { kind, target: step[kind] } : null;
}
