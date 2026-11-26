// review: compare the site before and after a change, and report what looks different
// and what newly went wrong.
import fs from 'node:fs';
import path from 'node:path';
import { writeStamp } from '../../core/project.mjs';
import { openCaptureBrowser } from '../snap.mjs';
import { createImageStore } from '../imagestore.mjs';
import { buildSheets } from '../sheets.mjs';
import { reportDir, writeReportData, renderReport } from '../report.mjs';
import { planReview } from './review-plan.mjs';
import { reviewViewport } from './review-page.mjs';

// One publish of a report holds 255 files and 64 MB. Staying under both leaves room for
// the page, the data and the contact sheets.
const MAX_REPORT_IMAGES = 220;
const MAX_REPORT_BYTES = 52 * 1024 * 1024;
const MS_PER_SECOND = 1000;

/** Read the --mutate script, which simulates a change on a site that cannot be edited. */
function readMutation(file) {
  if (!fs.existsSync(file)) throw new Error(`The --mutate file ${file} does not exist.`);
  return fs.readFileSync(file, 'utf8');
}

/**
 * Review every planned page at every width.
 * @returns {Promise<{ pages: object[], newProblems: number, warnings: object[] }>}
 *   `newProblems` counts each distinct new problem once per page, and each page that did not load.
 */
async function reviewPages(context) {
  const { config, plan } = context;
  const counted = new Set();
  const warnings = [];
  const pages = [];
  let newProblems = 0;

  for (const page of plan.pages) {
    const entry = { path: page, title: '', isNew: false, direct: plan.direct.includes(page), viewports: [] };
    const earlierMissing = [];
    for (const width of config.widths) {
      const result = await reviewViewport(context, page, width);
      entry.viewports.push(result.viewport);
      if (result.viewport.missing) continue;
      entry.title = result.title;
      earlierMissing.push(result.noEarlierVersion);
      for (const problem of result.viewport.problems.filter(found => found.isNew)) {
        const id = `${page}|${problem.kind}|${problem.text}`;
        if (!counted.has(id)) newProblems++;
        counted.add(id);
      }
      for (const text of result.viewport.warnings) warnings.push({ page, width, text });
    }
    entry.isNew = earlierMissing.length > 0 && earlierMissing.every(Boolean);
    if (entry.viewports.some(viewport => viewport.missing)) newProblems++;
    pages.push(entry);
  }
  return { pages, newProblems, warnings };
}

const hasSkippedImages = pages => pages.some(entry => entry.viewports.some(viewport => (viewport.sections || [])
  .some(section => (section.before && section.before.skipped) || (section.after && section.after.skipped))));

/**
 * Run a review.
 *
 * @param {{ config: object, headers: object, cleanup: object, log: (line: string) => void }} context
 * @param {{ base?: string, pages?: string[] | null, scope?: string, wait?: boolean, mutate?: string }} options
 * @returns {Promise<{ exitCode: 0 | 1, nothing: boolean, description: string, data?: object, sheets?: object, outDir?: string, usesBaseline?: boolean }>}
 *   Exit code 1 when there is a new problem. Throws when the review cannot run.
 */
export async function reviewCommand(context, options) {
  const { config, headers, cleanup, log } = context;
  const mutation = options.mutate ? readMutation(options.mutate) : null;
  const started = Date.now();
  try {
    const plan = await planReview(context, options);
    if (plan.nothing) {
      writeStamp(config, 'nothing to review');
      return { exitCode: 0, nothing: true, description: plan.description };
    }
    log(`Reviewing ${plan.pages.length} page${plan.pages.length > 1 ? 's' : ''}${plan.scope ? ` (only ${plan.scope})` : ''} against ${plan.description}`
      + (plan.shared ? '. Shared CSS, JS or images changed, so every page is checked.' : '.'));

    const outDir = reportDir(config, 'review');
    const images = createImageStore(path.join(outDir, 'img'), { maxFiles: MAX_REPORT_IMAGES, maxBytes: MAX_REPORT_BYTES });
    const browser = await openCaptureBrowser({ init: config.init, scope: plan.scope, headers, ignore: config.ignore, phoneUserAgent: config.phoneUserAgent });
    cleanup.add(browser.close);
    const reviewed = await reviewPages({ config, browser, plan, images, mutation });
    await browser.close();

    const sheets = await buildSheets(outDir, reviewed.pages);
    const data = {
      mode: 'review',
      project: config.name,
      generated: new Date().toISOString(),
      seconds: +((Date.now() - started) / MS_PER_SECOND).toFixed(1),
      base: plan.description,
      baseDesc: plan.description,
      changedFiles: plan.changedFiles,
      sharedChanged: plan.shared,
      widths: config.widths,
      pages: reviewed.pages,
      newProblems: reviewed.newProblems,
      imagesSkipped: hasSkippedImages(reviewed.pages),
      warnings: reviewed.warnings,
    };
    writeReportData(config, 'review', data);
    renderReport(config, 'review');
    writeStamp(config, 'review');
    return { exitCode: data.newProblems ? 1 : 0, nothing: false, description: plan.description, data, sheets, outDir, usesBaseline: !plan.beforeOrigin };
  } finally {
    await cleanup.run();
  }
}
