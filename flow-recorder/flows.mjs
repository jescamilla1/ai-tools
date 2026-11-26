#!/usr/bin/env node
// flows: replay every plan as a test and put the results on one page.
//
//   node flows.mjs <folder or plan.json> [more ...] [--mode run|shots|video] [--video-on fail|all] [--out <dir>]
//
//   --mode run       pass or fail lines only (fastest; no page)
//   --mode shots     page with a screenshot per step
//   --mode video     page with a video of every flow (default)
//   --video-on fail  check every flow quickly first, then record a video only of the ones that failed
//
// A flow passes when every step can be carried out and every "expect" holds.
// Exit code: 0 all passed, 1 at least one failed, 2 could not run.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../core/args.mjs';
import { prepareOutDir, fillTemplate, listFiles } from '../core/output.mjs';
import { loadPlan } from './plan.mjs';
import { runWalkthrough, summaryLine, MODES } from './run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const USAGE = 'usage: node flows.mjs <folder or plan.json> [more ...] [--mode run|shots|video] [--video-on fail|all] [--out <dir>]';

/** Plan files named directly, plus every .json file in each folder named. */
export function findPlanFiles(inputs) {
  return inputs.flatMap(input => {
    if (!fs.existsSync(input)) throw new Error(`Not found: ${input}`);
    if (!fs.statSync(input).isDirectory()) return [input];
    return fs.readdirSync(input).filter(name => name.endsWith('.json')).sort().map(name => path.join(input, name));
  });
}

/**
 * Run each plan and collect the outcomes.
 * @param {string[]} files
 * @param {{ mode: string, videoOn: 'all' | 'fail', outDir: string | null, onResult?: (outcome) => void }} options
 * @returns {Promise<object[]>} One outcome per plan, with `slug` and paths relative to outDir.
 */
export async function runFlows(files, { mode, videoOn, outDir, onResult = () => {} }) {
  const outcomes = [];
  const used = new Set();
  for (const file of files) {
    const slug = uniqueSlug(path.basename(file, '.json'), used);
    const flowDir = outDir ? path.join(outDir, slug) : null;
    let outcome;
    try {
      const plan = loadPlan(file);
      outcome = await runOne(plan, { mode, videoOn, flowDir });
    } catch (error) {
      outcome = couldNotRun(file, error);
    }
    outcomes.push(inFolder(outcome, slug));
    onResult(outcome);
  }
  return outcomes;
}

async function runOne(plan, { mode, videoOn, flowDir }) {
  const recordOnlyFailures = mode === 'video' && videoOn === 'fail';
  if (!recordOnlyFailures) {
    if (flowDir) fs.mkdirSync(flowDir, { recursive: true });
    return runWalkthrough(plan, { mode, outDir: flowDir });
  }
  // A quick pass with screenshots first. Only a flow that fails is replayed slowly for the video.
  fs.mkdirSync(flowDir, { recursive: true });
  const quick = await runWalkthrough(plan, { mode: 'shots', outDir: flowDir });
  if (quick.passed) return quick;
  fs.rmSync(flowDir, { recursive: true, force: true });
  fs.mkdirSync(flowDir, { recursive: true });
  return runWalkthrough(plan, { mode: 'video', outDir: flowDir });
}

function couldNotRun(file, error) {
  return {
    name: path.basename(file, '.json'), file: path.basename(file), mode: 'run',
    passed: false, failure: 'The flow could not run: ' + error.message.split('\n').join(' '),
    problems: [], steps: [], stepsTotal: 0, stepsDone: 0, video: null, seconds: 0, videoError: null,
  };
}

function uniqueSlug(name, used) {
  const base = name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'flow';
  let slug = base;
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
  used.add(slug);
  return slug;
}

/** Prefix an outcome's file paths with its folder, so the combined page can find them. */
function inFolder(outcome, slug) {
  const prefixed = value => (value ? `${slug}/${value}` : null);
  return {
    ...outcome,
    slug,
    video: prefixed(outcome.video),
    steps: outcome.steps.map(step => ({ ...step, img: prefixed(step.img) })),
  };
}

async function main() {
  const { words, flags } = parseArgs(process.argv.slice(2), ['mode', 'out', 'video-on']);
  const unknown = Object.keys(flags).filter(name => !['mode', 'out', 'video-on'].includes(name));
  if (!words.length || unknown.length) throw new Error(USAGE);

  const mode = flags.mode || 'video';
  const videoOn = flags['video-on'] || 'all';
  if (!MODES.includes(mode) || !['all', 'fail'].includes(videoOn)) throw new Error(USAGE);

  const files = findPlanFiles(words);
  if (!files.length) throw new Error('No plan files found in ' + words.join(', '));

  const outDir = mode === 'run'
    ? null
    : prepareOutDir(flags.out || path.join(path.dirname(path.resolve(files[0])), 'flows-out'), words);

  const startedAt = Date.now();
  const flows = await runFlows(files, { mode, videoOn, outDir, onResult: outcome => console.log(summaryLine(outcome)) });
  const failed = flows.filter(flow => !flow.passed).length;
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  console.log(`${flows.length - failed} of ${flows.length} flows passed. ${seconds}s.`);

  if (outDir) {
    const data = { generated: new Date().toISOString(), seconds, flows };
    fs.writeFileSync(path.join(outDir, 'index.html'), fillTemplate(path.join(HERE, 'flows.html'), data));
    fs.writeFileSync(path.join(outDir, 'data.json'), JSON.stringify(data));
    // What has to be published alongside the page.
    fs.writeFileSync(path.join(outDir, 'files.json'), JSON.stringify(listFiles(outDir, /\.(mp4|webm|jpg)$/).map(file => ({ path: file }))));
    console.log(`Page: ${path.relative(process.cwd(), path.join(outDir, 'index.html')).replace(/\\/g, '/')}`);
  }
  return failed ? 1 : 0;
}

// Run only when started as a script, so the functions above can be imported elsewhere.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    code => process.exit(code),
    error => { console.error(error.message); process.exit(2); },
  );
}
