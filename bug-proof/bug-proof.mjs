#!/usr/bin/env node
// bug-proof: check whether a reported bug really happens, and later show that it is fixed.
//
//   node bug-proof.mjs reproduce <plan.json> [--out <dir>]
//   node bug-proof.mjs prove <plan.json> [--out <dir>]
//
// The plan is a walkthrough plan whose "expect" conditions describe the CORRECT behaviour.
// While the bug exists an expectation fails, and that failure is the reproduction.
// After the fix the same plan passes, and that pass is the proof.
//
// Both runs are recorded and shown on one page (index.html in the out folder).
// Exit codes  reproduce: 0 reproduced, 1 not reproduced, 2 could not tell or could not run
//             prove:     0 fixed,      1 still broken,   2 could not tell or could not run
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../core/args.mjs';
import { ensureOutDir, prepareOutDir, fillTemplate, listFiles } from '../core/output.mjs';
import { loadPlan } from '../flow-recorder/plan.mjs';
import { runWalkthrough } from '../flow-recorder/run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const USAGE = 'usage: node bug-proof.mjs reproduce|prove <plan.json> [--out <dir>]';
const STATE_FILE = 'state.json';

/**
 * What a run says about the bug.
 *
 * Only an expectation that does not hold counts as seeing the bug. A step whose target
 * cannot be found, or a page that will not load, means the steps could not be followed,
 * which says nothing about the bug either way.
 *
 * @param {'reproduce' | 'prove'} phase
 * @param {{ passed: boolean, failureKind: string | null }} outcome
 * @returns {'reproduced' | 'not-reproduced' | 'fixed' | 'still-broken' | 'blocked'}
 */
export function verdictOf(phase, outcome) {
  if (outcome.passed) return phase === 'reproduce' ? 'not-reproduced' : 'fixed';
  if (outcome.failureKind === 'expect') return phase === 'reproduce' ? 'reproduced' : 'still-broken';
  return 'blocked';
}

const EXIT_CODES = { 'reproduced': 0, 'fixed': 0, 'not-reproduced': 1, 'still-broken': 1, 'blocked': 2 };

const SUMMARIES = {
  'reproduced': 'REPRODUCED. The page does not do what the report says it should.',
  'not-reproduced': 'NOT REPRODUCED. Every step worked and every expectation held.',
  'fixed': 'FIXED. The same steps now pass.',
  'still-broken': 'STILL BROKEN. The same expectation fails.',
  'blocked': 'COULD NOT TELL. The steps could not be followed, so this says nothing about the bug.',
};

/**
 * Run one phase and record it.
 * @param {'reproduce' | 'prove'} phase
 * @param {import('../flow-recorder/plan.mjs').Plan} plan
 * @param {string} outDir  Folder for this plan's report; kept between the two phases.
 * @returns {Promise<{ verdict: string, outcome: object }>}
 */
export async function runPhase(phase, plan, outDir) {
  const phaseDir = prepareOutDir(path.join(outDir, phase), [plan.file]);
  const outcome = await runWalkthrough(plan, { mode: 'video', outDir: phaseDir });
  const verdict = verdictOf(phase, outcome);
  const inPhase = value => (value ? `${phase}/${value}` : null);
  const record = {
    verdict,
    at: new Date().toISOString(),
    site: plan.base.url || 'local files',
    outcome: {
      ...outcome,
      video: inPhase(outcome.video),
      steps: outcome.steps.map(step => ({ ...step, img: inPhase(step.img) })),
    },
  };

  const state = readState(outDir);
  state.name = plan.name;
  state.issue = plan.issue || state.issue || null;
  state[phase] = record;
  // A new reproduction makes any earlier proof out of date.
  if (phase === 'reproduce') delete state.prove;
  writeReport(outDir, state);
  return record;
}

function readState(outDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(outDir, STATE_FILE), 'utf8'));
  } catch {
    return {};
  }
}

function writeReport(outDir, state) {
  fs.writeFileSync(path.join(outDir, STATE_FILE), JSON.stringify(state));
  const title = state.issue?.number ? `Issue ${state.issue.number} check` : `${state.name} check`;
  fs.writeFileSync(path.join(outDir, 'index.html'), fillTemplate(path.join(HERE, 'report.html'), state, { title }));
  const files = listFiles(outDir, /\.(mp4|webm|jpg)$/).map(file => ({ path: file }));
  fs.writeFileSync(path.join(outDir, 'files.json'), JSON.stringify(files));
}

async function main() {
  const { words, flags } = parseArgs(process.argv.slice(2), ['out'], []);
  const [phase, planFile] = words;
  if (words.length !== 2 || !['reproduce', 'prove'].includes(phase)) throw new Error(USAGE);

  const plan = loadPlan(planFile);
  const hasExpectation = plan.steps.some(step => step.expect);
  if (!hasExpectation) {
    throw new Error('The plan has no "expect". Add one that states the correct behaviour; without it a run cannot show the bug.');
  }

  const chosen = flags.out || path.join(plan.folder, `${path.basename(plan.file, '.json')}-proof`);
  const outDir = ensureOutDir(chosen, [plan.file]);
  if (phase === 'prove' && !readState(outDir).reproduce) {
    console.log('Note: there is no reproduction on record for this plan, so a pass here does not show that anything was fixed.');
  }

  const { verdict, outcome } = await runPhase(phase, plan, outDir);
  console.log(SUMMARIES[verdict]);
  if (outcome.failure) console.log('  ' + outcome.failure);
  for (const problem of outcome.problems) console.log(`  Step ${problem.step}: ${problem.text}`);
  if (outcome.videoError) console.log('  No video: ' + outcome.videoError);
  console.log(`Page: ${path.relative(process.cwd(), path.join(outDir, 'index.html')).replace(/\\/g, '/')}`);
  return EXIT_CODES[verdict];
}

// Run only when started as a script, so the functions above can be imported elsewhere.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    code => process.exit(code),
    error => { console.error(error.message); process.exit(2); },
  );
}
