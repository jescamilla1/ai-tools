#!/usr/bin/env node
// page-review: before/after review and page audit in headless Chrome over the DevTools Protocol.
// No dependencies (Node 22+, Chrome or Edge). Reads page-review.config.json from the project.
//
//   node check.mjs review [--base <git ref>] [--pages /a,/b] [--scope <selector>] [--wait] [--mutate <file>]
//   node check.mjs snapshot [--pages /a,/b] [--scope <selector>]   save the current site as the baseline for later reviews
//   node check.mjs audit <page>
//   node check.mjs shots <page> [--widths 1280,375] [--scope <selector>]   capture a page's sections as images
//   node check.mjs render review|audit          rebuild the report page from data.json and notes.json
//   node check.mjs skip                         mark the current UI files as checked without running
//
// Exit code: 0 clean, 1 problems found, 2 could not run.
import { parseArgs, pageList } from '../core/args.mjs';
import { loadConfig, extraHeaders, writeStamp } from '../core/project.mjs';
import { createCleanup } from './cleanup.mjs';
import { pageFromArgument } from './site.mjs';
import { renderReport, REPORT_KINDS } from './report.mjs';
import { reviewCommand } from './commands/review.mjs';
import { snapshotCommand } from './commands/snapshot.mjs';
import { auditCommand } from './commands/audit.mjs';
import { shotsCommand } from './commands/shots.mjs';
import { printReview, printSnapshot, printAudit, printShots, relativePath } from './commands/print.mjs';

const EXIT_CLEAN = 0;
const EXIT_COULD_NOT_RUN = 2;
// Widths outside this range are typos, not viewports anyone means to capture.
const MIN_WIDTH_PX = 100;
const MAX_WIDTH_PX = 10_000;

const USAGE = 'usage: node check.mjs review [--base ref] [--pages a,b] [--scope sel] [--wait] [--mutate file] | snapshot [--pages a,b] [--scope sel] | audit <page> | shots <page> [--widths 1280,375] [--scope sel] | render review|audit | skip';

/** Which flags each command accepts. Anything else is refused, so a typo is not silently ignored. */
const FLAGS = {
  review: { valued: ['base', 'pages', 'scope', 'mutate'], switches: ['wait'] },
  snapshot: { valued: ['pages', 'scope'], switches: [] },
  audit: { valued: [], switches: [] },
  shots: { valued: ['widths', 'scope'], switches: [] },
  render: { valued: [], switches: [] },
  skip: { valued: [], switches: [] },
};

function requirePage(words, command) {
  if (!words[0]) throw new Error(`usage: node check.mjs ${command} <page>, for example: ${command} about.html`);
  return pageFromArgument(words[0]);
}

function parseWidths(text) {
  const widths = String(text).split(',').map(part => Number(part.trim()));
  if (widths.some(width => !Number.isInteger(width) || width < MIN_WIDTH_PX || width > MAX_WIDTH_PX)) {
    throw new Error(`--widths takes whole numbers from ${MIN_WIDTH_PX} to ${MAX_WIDTH_PX}, separated by commas, for example 1280,375.`);
  }
  return widths;
}

/** What each command does with its arguments. Each returns the exit code. */
const HANDLERS = {
  async review(context, words, flags) {
    const result = await reviewCommand(context, {
      base: flags.base, pages: flags.pages ? pageList(flags.pages) : null, scope: flags.scope, wait: Boolean(flags.wait), mutate: flags.mutate,
    });
    printReview(result, context.log);
    return result.exitCode;
  },
  async snapshot(context, words, flags) {
    const result = await snapshotCommand(context, { pages: flags.pages ? pageList(flags.pages) : null, scope: flags.scope });
    printSnapshot(result, context.log);
    return result.exitCode;
  },
  async audit(context, words) {
    const result = await auditCommand(context, { page: requirePage(words, 'audit') });
    printAudit(result, context.log);
    return result.exitCode;
  },
  async shots(context, words, flags) {
    const result = await shotsCommand(context, {
      page: requirePage(words, 'shots'), widths: flags.widths ? parseWidths(flags.widths) : undefined, scope: flags.scope,
    });
    printShots(result, context.log);
    return result.exitCode;
  },
  async render(context, words) {
    const kind = words[0] || 'review';
    if (!REPORT_KINDS.includes(kind)) throw new Error(`render takes review or audit, not "${kind}".`);
    context.log('report: ' + relativePath(renderReport(context.config, kind)));
    return EXIT_CLEAN;
  },
  async skip(context) {
    writeStamp(context.config, 'skipped');
    context.log('Marked the current UI files as checked.');
    return EXIT_CLEAN;
  },
};

async function run(argv, cleanup) {
  const [command, ...rest] = argv;
  if (!Object.hasOwn(FLAGS, command)) throw new Error(USAGE);
  const { words, flags } = parseArgs(rest, FLAGS[command].valued, FLAGS[command].switches);

  const config = loadConfig(process.cwd());
  if (!config) throw new Error('No page-review.config.json found in this folder, its parents, or its subfolders. See the README for a starter config.');
  const context = { config, headers: extraHeaders(config), cleanup, log: console.log };
  return HANDLERS[command](context, words, flags);
}

/** Let buffered output reach a pipe before the process ends. */
function flushOutput() {
  const drain = stream => new Promise(resolve => stream.write('', resolve));
  return Promise.all([drain(process.stdout), drain(process.stderr)]);
}

const cleanup = createCleanup();
const stopOnSignal = async () => {
  await cleanup.run();
  process.exit(EXIT_COULD_NOT_RUN);
};
process.once('SIGINT', stopOnSignal);
process.once('SIGTERM', stopOnSignal);

let exitCode = EXIT_COULD_NOT_RUN;
try {
  exitCode = await run(process.argv.slice(2), cleanup);
} catch (error) {
  console.error(process.env.PAGE_REVIEW_DEBUG ? error.stack : error.message);
} finally {
  await cleanup.run();
}
await flushOutput();
process.exit(exitCode);
