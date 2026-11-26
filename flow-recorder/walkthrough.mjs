#!/usr/bin/env node
// walkthrough: replay one plan of steps on a site.
//
//   node walkthrough.mjs <plan.json> [--mode video|shots|run] [--out <dir>]
//
//   video (default)  captioned video, a screenshot per step, and a page holding both
//   shots            a screenshot per step and the page, no video
//   run              pass or fail only; writes nothing
//
// Exit code: 0 passed, 1 a step failed or the video could not be made, 2 could not run.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from '../core/args.mjs';
import { prepareOutDir } from '../core/output.mjs';
import { loadPlan } from './plan.mjs';
import { runWalkthrough, writePlayerPage, summaryLine, MODES } from './run.mjs';

const USAGE = 'usage: node walkthrough.mjs <plan.json> [--mode video|shots|run] [--out <dir>]';

async function main() {
  const { words, flags } = parseArgs(process.argv.slice(2), ['mode', 'out']);
  const unknown = Object.keys(flags).filter(name => !['mode', 'out'].includes(name));
  if (words.length !== 1 || unknown.length) throw new Error(USAGE);

  const mode = flags.mode || 'video';
  if (!MODES.includes(mode)) throw new Error(`Unknown mode "${mode}". ${USAGE}`);

  const plan = loadPlan(words[0]);
  let outDir = null;
  if (mode !== 'run') {
    const chosen = flags.out || path.join(plan.folder, `${path.basename(plan.file, '.json')}-out`);
    outDir = prepareOutDir(chosen, [plan.file]);
  }

  const outcome = await runWalkthrough(plan, { mode, outDir });
  if (outDir) {
    writePlayerPage(outcome, outDir, plan.base.url || plan.siteName);
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(outcome));
  }

  console.log(summaryLine(outcome));
  if (outDir) console.log(`Output in ${path.relative(process.cwd(), outDir).replace(/\\/g, '/') || '.'}/`);
  return outcome.passed && !outcome.videoError ? 0 : 1;
}

main().then(
  code => process.exit(code),
  error => { console.error(error.message); process.exit(2); },
);
