// A saved copy of a site (the baseline) that later reviews compare against.
//
// out/baseline/meta.json              when and from where it was taken
// out/baseline/<page>.<width>.json    one capture's details
// out/baseline/<page>.<width>.<section>.png|jpg   its sections
//
// A baseline is written into a temporary folder beside it and moved into place only once
// the whole run has succeeded, so a run that fails never leaves a half-written or empty baseline.
import fs from 'node:fs';
import path from 'node:path';
import { captureName, encodeName } from './names.mjs';

// Bump when the stored layout changes, so an old baseline is refused instead of misread.
const FORMAT = 2;

const baselineDir = config => path.join(config.out, 'baseline');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/**
 * The saved baseline's details, or null if there is none.
 * @returns {{ taken: string, origin: string, fingerprint: string | null, pages: string[], widths: number[], scope: string | null } | null}
 *   Throws if the baseline was saved by an older version of the tool.
 */
export function readMeta(config) {
  const file = path.join(baselineDir(config), 'meta.json');
  if (!fs.existsSync(file)) return null;
  let meta;
  try {
    meta = readJson(file);
  } catch {
    throw new Error(`The baseline details in ${file} cannot be read. Run snapshot again.`);
  }
  if (meta.format !== FORMAT) throw new Error('The saved baseline was made by an older version of page-review. Run snapshot again.');
  return meta;
}

/**
 * One saved capture with its images loaded.
 * @returns {object | null} null if this page at this width was not saved.
 */
export function readSnap(config, page, width) {
  const dir = baselineDir(config);
  const file = path.join(dir, `${encodeName(page)}.${width}.json`);
  if (!fs.existsSync(file)) return null;
  const snap = readJson(file);
  for (const block of snap.blocks) {
    try {
      block.png = fs.readFileSync(path.join(dir, block.file + '.png'));
      block.jpg = fs.readFileSync(path.join(dir, block.file + '.jpg'));
    } catch {
      throw new Error(`The baseline is missing images for ${page} at ${width}px. Run snapshot again.`);
    }
  }
  return snap;
}

/**
 * Start writing a new baseline into a temporary folder.
 *
 * @param {object} config
 * @param {{ keepExisting?: boolean }} options With `keepExisting`, the current baseline is copied
 *   in first, so a partial snapshot (a few pages) leaves the other pages as they were.
 * @returns {{ save: (snap: object) => void, commit: (meta: object) => void, discard: () => void }}
 *   `commit` swaps the temporary folder in for the baseline. `discard` deletes it; it is safe
 *   to call after `commit`.
 */
export function beginBaseline(config, { keepExisting = false } = {}) {
  const live = baselineDir(config);
  fs.mkdirSync(config.out, { recursive: true });
  const staging = fs.mkdtempSync(path.join(config.out, 'baseline-tmp-'));
  if (keepExisting && fs.existsSync(live)) fs.cpSync(live, staging, { recursive: true });

  return {
    save: snap => writeSnap(staging, snap),
    commit(meta) {
      fs.writeFileSync(path.join(staging, 'meta.json'), JSON.stringify({ ...meta, format: FORMAT }));
      swapIn(staging, live);
    },
    discard() {
      fs.rmSync(staging, { recursive: true, force: true });
    },
  };
}

/** Replace `live` with `staging`, putting the old one back if the swap fails part way. */
function swapIn(staging, live) {
  const previous = live + '-old';
  fs.rmSync(previous, { recursive: true, force: true });
  const hadPrevious = fs.existsSync(live);
  if (hadPrevious) fs.renameSync(live, previous);
  try {
    fs.renameSync(staging, live);
  } catch (error) {
    if (hadPrevious) fs.renameSync(previous, live);
    throw error;
  }
  fs.rmSync(previous, { recursive: true, force: true });
}

function writeSnap(dir, snap) {
  const prefix = `${encodeName(snap.page)}.${snap.width}.`;
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(prefix)) fs.rmSync(path.join(dir, name), { force: true });
  }
  const blocks = snap.blocks.map(block => {
    const file = captureName(snap.page, snap.width, block.key);
    fs.writeFileSync(path.join(dir, file + '.png'), block.png);
    fs.writeFileSync(path.join(dir, file + '.jpg'), block.jpg);
    return { key: block.key, label: block.label, y: block.y, h: block.h, hash: block.hash, file };
  });
  const stored = {
    page: snap.page, width: snap.width, status: snap.status, loaded: snap.loaded,
    blocks, measured: snap.measured, errors: snap.errors, failed: snap.failed,
    behaviour: snap.behaviour || {}, warnings: snap.warnings,
  };
  fs.writeFileSync(path.join(dir, `${encodeName(snap.page)}.${snap.width}.json`), JSON.stringify(stored));
}
