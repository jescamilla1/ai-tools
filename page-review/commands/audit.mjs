// audit: inspect one page at three widths and list what is wrong with it, by severity.
import path from 'node:path';
import { screenshot, reportScale } from '../../core/capture.mjs';
import { openCaptureBrowser, snapPage, failedToLoad, loadFailure } from '../snap.mjs';
import { runProbe } from '../probes.mjs';
import { openSite } from '../site.mjs';
import { createImageStore } from '../imagestore.mjs';
import { reportDir, writeReportData, renderReport } from '../report.mjs';
import { encodeName } from '../names.mjs';

const AUDIT_WIDTHS = [1280, 768, 375];   // desktop, tablet, phone
const FACTS_WIDTH = 1280;                // page facts are the same at every width; take them once
const MAX_ISSUE_CROPS = 30;              // close-ups of an issue; more would swamp the report
const CROP_PADDING_PX = 28;              // context above and below the offending element
const MAX_CROP_HEIGHT = 520;
const MAX_EXAMPLES = 5;                  // example locations kept per issue
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };
const OVERFLOW_TOLERANCE_PX = 1;         // sub-pixel rounding
const MS_PER_SECOND = 1000;

const SCRIPT_ISSUE_DEFAULTS = { count: 1, where: [], rect: null };

/** Console errors and failed requests, turned into issues like the probe's. */
function issuesFromProblems(snap) {
  const consoleErrors = snap.errors.map(detail => ({
    ...SCRIPT_ISSUE_DEFAULTS, rule: 'console-error', severity: 'high', category: 'Scripts', title: 'Console error on load',
    detail, fix: 'Open the page with DevTools and fix the script error.',
  }));
  const failedRequests = snap.failed.map(detail => ({
    ...SCRIPT_ISSUE_DEFAULTS, rule: 'failed-request', severity: 'high', category: 'Links', title: 'A file the page asks for does not load',
    detail, fix: 'Correct the path or add the missing file.', where: [detail],
  }));
  return [...consoleErrors, ...failedRequests];
}

/** Console errors and failed requests are different issues for different messages; other rules are one issue per title. */
function mergeKey(issue) {
  const perDetail = issue.rule === 'console-error' || issue.rule === 'failed-request';
  return issue.rule + '|' + issue.title + (perDetail ? '|' + issue.detail : '');
}

async function cropOf(session, issue, width) {
  const top = Math.max(0, Math.round(issue.rect.y) - CROP_PADDING_PX);
  const height = Math.min(Math.round(issue.rect.h) + CROP_PADDING_PX * 2, MAX_CROP_HEIGHT);
  return screenshot(session, { y: top, width, height, scale: reportScale(width) }, 'jpeg');
}

/** Add an issue seen at one width to the merged list, combining it with the same issue seen at another. */
function mergeIssue(merged, issue, width) {
  const key = mergeKey(issue);
  const existing = merged.get(key);
  if (existing) {
    existing.viewports.push(width);
    existing.count = Math.max(existing.count, issue.count);
    existing.where = [...new Set([...existing.where, ...(issue.where || [])])].slice(0, MAX_EXAMPLES);
    return existing;
  }
  const { rect, ...rest } = issue;
  const item = { ...rest, where: (issue.where || []).slice(0, MAX_EXAMPLES), viewports: [width], img: null, source: 'script' };
  merged.set(key, item);
  return item;
}

/** Load the page at one width, run the audit probe, and save the section captures. */
async function auditWidth(browser, images, { origin, page, width }) {
  const snap = await snapPage(browser, { origin, page, width, png: false, measure: false });
  if (failedToLoad(snap)) throw new Error(loadFailure(snap));
  const probed = await runProbe(browser.session, 'audit-probe');
  const size = await browser.session.evaluate(`({
    height: document.documentElement.scrollHeight,
    width: document.documentElement.scrollWidth,
    viewport: window.__w || innerWidth,
  })`);
  const viewport = {
    w: width,
    height: size.height,
    overflow: size.width > size.viewport + OVERFLOW_TOLERANCE_PX,
    sections: snap.blocks.map(block => ({
      id: block.key, label: block.label, h: block.h, img: images.save(`${width}-${encodeName(block.key)}.jpg`, block.jpg),
    })),
  };
  return { snap, probed, viewport };
}

/**
 * Audit one page.
 *
 * @param {{ config: object, headers: object, cleanup: object, log: (line: string) => void }} context
 * @param {{ page: string }} options Page path, for example `/about.html`.
 * @returns {Promise<{ exitCode: 0 | 1, page: string, issues: object[], seconds: number, outDir: string }>}
 *   Exit code 1 when there is a high-severity issue. Throws when the page does not load.
 */
export async function auditCommand(context, { page }) {
  const { config, headers, cleanup } = context;
  const started = Date.now();
  try {
    const outDir = reportDir(config, 'audit');
    const images = createImageStore(path.join(outDir, 'img'));
    const site = await openSite(config);
    cleanup.add(site.close);
    const browser = await openCaptureBrowser({ init: config.init, headers, ignore: config.ignore, phoneUserAgent: config.phoneUserAgent });
    cleanup.add(browser.close);

    const merged = new Map();
    const viewports = [];
    const errors = new Set();
    const failed = new Set();
    let facts = {};
    let crops = 0;

    for (const width of AUDIT_WIDTHS) {
      const { snap, probed, viewport } = await auditWidth(browser, images, { origin: site.origin, page, width });
      viewports.push(viewport);
      if (width === FACTS_WIDTH) facts = { ...probed.facts, requests: snap.requests };
      snap.errors.forEach(error => errors.add(error));
      snap.failed.forEach(request => failed.add(request));

      for (const issue of [...probed.issues, ...issuesFromProblems(snap)]) {
        const item = mergeIssue(merged, issue, width);
        if (!item.img && issue.rect && issue.rect.h > 0 && crops < MAX_ISSUE_CROPS) {
          item.img = images.save(`issue-${crops++}-${issue.rule}.jpg`, await cropOf(browser.session, issue, width));
        }
      }
    }
    facts.errors = [...errors];
    facts.failed = [...failed];

    const issues = [...merged.values()]
      .map(issue => ({ ...issue, viewports: issue.viewports.sort((first, second) => first - second) }))
      .sort((first, second) => SEVERITY_ORDER[first.severity] - SEVERITY_ORDER[second.severity] || first.category.localeCompare(second.category));
    const seconds = +((Date.now() - started) / MS_PER_SECOND).toFixed(1);
    writeReportData(config, 'audit', {
      mode: 'audit', project: config.name, generated: new Date().toISOString(), seconds, page,
      title: facts.title || '', facts, issues,
      viewports: viewports.sort((first, second) => first.w - second.w),
    });
    renderReport(config, 'audit');
    return { exitCode: issues.some(issue => issue.severity === 'high') ? 1 : 0, page, issues, seconds, outDir };
  } finally {
    await cleanup.run();
  }
}
