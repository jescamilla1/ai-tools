// Comparing two captures of the same page. Pure functions: no files, no browser.
import { pixelDiff } from '../core/image.mjs';

// Pages are the same width as their window to within this many pixels; sub-pixel rounding
// makes some a pixel wider.
const OVERFLOW_TOLERANCE_PX = 1;

/**
 * The block keys of both versions in page order. A key only in the new version goes right
 * after the key before it in the new version, so an inserted block lands where it sits.
 * @returns {string[]}
 */
export function mergeBlockKeys(beforeBlocks, afterBlocks) {
  const keys = beforeBlocks.map(block => block.key);
  afterBlocks.forEach((block, index) => {
    if (keys.includes(block.key)) return;
    const previous = afterBlocks[index - 1];
    keys.splice(previous ? keys.indexOf(previous.key) + 1 : 0, 0, block.key);
  });
  return keys;
}

/**
 * Match blocks by key and sort them into unchanged, changed, added and removed.
 * Blocks with equal hashes are unchanged without looking at pixels; others are compared
 * pixel by pixel, so a re-encoded but identical-looking block still counts as unchanged.
 *
 * @param {Array<{ key: string, label: string, hash: string, png: Buffer }>} beforeBlocks
 * @param {Array<{ key: string, label: string, hash: string, png: Buffer }>} afterBlocks
 * @returns {{ sections: Section[], unchanged: number }}
 *
 * @typedef {object} Section
 * @property {string} key
 * @property {string} label
 * @property {'changed' | 'added' | 'removed'} state
 * @property {number | null} pct   Share of pixels that differ; null unless both versions exist and are the same size.
 * @property {object | null} before  The block in the earlier version.
 * @property {object | null} after   The block in the current version.
 */
export function diffBlocks(beforeBlocks, afterBlocks) {
  const sections = [];
  let unchanged = 0;
  for (const key of mergeBlockKeys(beforeBlocks, afterBlocks)) {
    const before = beforeBlocks.find(block => block.key === key) || null;
    const after = afterBlocks.find(block => block.key === key) || null;
    if (before && after) {
      const comparison = compareBlocks(before, after);
      if (!comparison.differs) {
        unchanged++;
        continue;
      }
      sections.push({ key, label: after.label, state: 'changed', pct: comparison.percent, before, after });
    } else {
      sections.push({ key, label: (after || before).label, state: after ? 'added' : 'removed', pct: null, before, after });
    }
  }
  return { sections, unchanged };
}

/** Do two blocks with the same key look different? */
export function compareBlocks(before, after) {
  if (before.hash === after.hash) return { differs: false, percent: 0 };
  return pixelDiff(before.png, after.png);
}

/**
 * Differences in computed style between the elements two versions have in common.
 * Elements are matched by the key the review probe gave them.
 *
 * @returns {{ changes: Array<{ el: string, prop: string, before: string, after: string }>, added: number, removed: number }}
 *   `added` and `removed` count elements present in only one version.
 */
export function diffLandmarks(beforeLandmarks, afterLandmarks) {
  const before = beforeLandmarks || {};
  const after = afterLandmarks || {};
  const changes = [];
  let added = 0;
  for (const [element, properties] of Object.entries(after)) {
    if (!before[element]) {
      added++;
      continue;
    }
    for (const [property, value] of Object.entries(properties)) {
      if (before[element][property] !== value) changes.push({ el: element, prop: property, before: before[element][property], after: value });
    }
  }
  const removed = Object.keys(before).filter(element => !after[element]).length;
  return { changes, added, removed };
}

const contrastKey = failure => failure.el + failure.fg + failure.bg;

/** The failing-contrast list with each entry marked `isNew` when the earlier version did not have it. */
export function markNewContrast(afterFailing, beforeFailing) {
  const known = new Set((beforeFailing || []).map(contrastKey));
  return afterFailing.map(failure => ({ ...failure, isNew: !known.has(contrastKey(failure)) }));
}

/**
 * Everything wrong with one capture, as a flat list.
 * `key` identifies a problem across versions, so text that varies (a pixel width) does not
 * make the same problem look new.
 *
 * @returns {Array<{ kind: string, key: string, text: string }>}
 */
export function collectProblems(snap) {
  const problems = [];
  for (const text of snap.errors) problems.push({ kind: 'Console error', key: 'error|' + text, text });
  for (const text of snap.failed) problems.push({ kind: 'Failed request', key: 'failed|' + text, text });

  const measured = snap.measured;
  if (measured && measured.scrollW > measured.vw + OVERFLOW_TOLERANCE_PX) {
    const widest = measured.offenders.join(', ') || 'unknown';
    problems.push({
      kind: 'Horizontal overflow',
      key: 'overflow',
      text: `Page is ${measured.scrollW}px wide in a ${measured.vw}px window. Widest: ${widest}`,
    });
  }
  for (const check of Object.values(snap.behaviour || {})) {
    if (check.pass === false) problems.push({ kind: 'Behaviour', key: 'behaviour|' + check.label, text: `${check.label}: ${check.observed}` });
  }
  // Text over a gradient or picture is only an estimate, so it is shown for a look by eye and not counted.
  for (const failure of measured ? measured.contrast.failing : []) {
    if (failure.overImage) continue;
    problems.push({
      kind: 'Contrast',
      key: 'contrast|' + contrastKey(failure),
      text: `"${failure.text}" is ${failure.ratio}:1, needs ${failure.need}:1 (${failure.fg} on ${failure.bg})`,
    });
  }
  return problems;
}

/**
 * Split the current version's problems into new ones and ones the earlier version had.
 * Without an earlier version everything is new.
 *
 * @param {object} afterSnap
 * @param {object | null} beforeSnap
 * @returns {Array<{ kind: string, text: string, isNew: boolean }>}
 */
export function classifyProblems(afterSnap, beforeSnap) {
  const known = new Set(beforeSnap ? collectProblems(beforeSnap).map(problem => problem.key) : []);
  return collectProblems(afterSnap).map(({ kind, key, text }) => ({ kind, text, isNew: !known.has(key) }));
}
