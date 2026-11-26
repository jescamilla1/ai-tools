// Behaviour checks: scripts that click through a page and report whether it still works.
// checks/_generic.js runs on every page. A project adds checks/<page>.js for its own pages.
import fs from 'node:fs';
import path from 'node:path';
import { slugOf } from '../core/project.mjs';
import { loadPage, snapPage, failedToLoad } from './snap.mjs';
import { readOwnCheck, runFunctionSource } from './probes.mjs';

import { PAGE_SCRIPT_FAILED } from '../core/browser.mjs';

/**
 * Where a project keeps the checks for one page: `home.js` for `/`, `groundwork-tools.js`
 * for `/groundwork/tools/`. Named by the friendly slug because people write these files.
 * @returns {string} Absolute path; the file may not exist.
 */
export function pageChecksFile(config, page) {
  return path.join(config.checks, slugOf(page) + '.js');
}

/**
 * Run the generic checks and, if the file exists, the page's own checks, in the page that
 * is already open. A check that throws is reported as a failing "runner" entry, because a
 * silent skip would read as a pass.
 *
 * @returns {Promise<Record<string, { label: string, desc: string, pass: boolean, observed: string }>>}
 */
export async function runChecks(session, checksFile) {
  const results = {};
  try {
    Object.assign(results, (await runFunctionSource(session, readOwnCheck('_generic'))) || {});
    if (checksFile && fs.existsSync(checksFile)) {
      Object.assign(results, (await runFunctionSource(session, fs.readFileSync(checksFile, 'utf8'))) || {});
    }
  } catch (error) {
    if (error.code !== PAGE_SCRIPT_FAILED) throw error;
    results.runner = { label: 'Behaviour checks', desc: 'The checks could not run.', pass: false, observed: error.message };
  }
  return results;
}

/**
 * Load a page with motion on, as a visitor sees it, and run its behaviour checks.
 * Motion has to be on: a menu that animates open never opens with reduced motion.
 *
 * @param {Browser} browser
 * @param {{ origin: string, page: string, width: number, mutation?: string | null }} request
 * @param {string | null} checksFile
 * @returns {Promise<{ checks: object, errors: string[], failed: string[] }>}
 *   Console errors and failed requests seen while the checks ran are returned too.
 */
export async function runBehaviour(browser, request, checksFile) {
  const load = await loadPage(browser, { ...request, reducedMotion: false });
  if (!load.loaded) return { checks: {}, errors: [], failed: [] };
  const checks = await runChecks(browser.session, checksFile);
  const { errors, failed } = browser.problems.read();
  return { checks, errors, failed };
}

/**
 * Capture a page and run its behaviour checks, as one result.
 * Errors and failed requests from both passes are combined.
 *
 * @returns {Promise<Snap & { behaviour: object }>}
 */
export async function snapWithBehaviour(browser, request, checksFile) {
  const snap = await snapPage(browser, request);
  snap.behaviour = {};
  if (failedToLoad(snap)) return snap;

  const behaviour = await runBehaviour(browser, request, checksFile);
  snap.behaviour = behaviour.checks;
  snap.errors = [...new Set([...snap.errors, ...behaviour.errors])];
  snap.failed = [...new Set([...snap.failed, ...behaviour.failed])];
  return snap;
}
