// Deciding what a review compares: which pages, what "before" is and where it is served from.
import fs from 'node:fs';
import path from 'node:path';
import { serveFolder } from '../../core/serve.mjs';
import { defaultBase, describeRef, changedFiles, pagesForChanges, extractSite } from '../git.mjs';
import { sitePages, openSite, waitForRebuild } from '../site.mjs';
import { readMeta } from '../baseline.mjs';

/**
 * @typedef {object} ReviewPlan
 * @property {boolean} nothing        True when no page is affected, so there is nothing to review.
 * @property {string} description     What "before" is, in words.
 * @property {string[]} pages
 * @property {string[]} direct        Pages whose own file changed.
 * @property {boolean} shared         A stylesheet, script or image changed.
 * @property {string[]} changedFiles
 * @property {string | null} scope    CSS selector the review is limited to.
 * @property {string | null} beforeOrigin  Where the earlier version is served, or null to use the saved baseline.
 * @property {string} afterOrigin     Where the current version is served.
 */

/**
 * Work out what to review. Opens servers and extracts the earlier version as needed, and
 * registers each with `cleanup`.
 *
 * @param {{ config: object, headers: object, cleanup: object, log: (line: string) => void }} context
 * @param {{ base?: string, pages?: string[] | null, scope?: string, wait?: boolean }} options
 * @returns {Promise<ReviewPlan>}
 * @throws When the earlier version cannot be found (no baseline, unknown ref, site not in git).
 */
export async function planReview(context, options) {
  const { config } = context;
  const remote = Boolean(config.target.url);
  const scope = options.scope ?? config.scope;

  if (config.before === 'git' && !remote) return planFromGit(context, options, scope);
  if (typeof config.before === 'object' && config.before.url) return planFromUrl(context, options, scope);
  return planFromBaseline(context, options);
}

async function servedAfter(context) {
  const site = await openSite(context.config);
  context.cleanup.add(site.close);
  return site.origin;
}

async function planFromGit(context, options, scope) {
  const { config, headers, cleanup } = context;
  const base = describeRef(config.root, options.base ?? defaultBase(config.root));
  const files = changedFiles(config.root, base.ref);
  const allPages = await sitePages(config, { headers });
  const found = pagesForChanges(files, {
    siteDir: config.target.dir,
    root: config.root,
    allPages,
    exists: file => fs.existsSync(path.join(config.target.dir, file)),
  });
  const pages = options.pages || found.pages;
  const plan = { description: base.description, pages, direct: found.direct, shared: found.shared, changedFiles: files, scope, beforeOrigin: null, afterOrigin: '' };
  if (!pages.length) return { ...plan, nothing: true };

  const beforeFolder = await extractSite(config.root, base.ref, config.target.dir);
  cleanup.add(() => fs.rmSync(beforeFolder, { recursive: true, force: true }));
  const beforeServer = await serveFolder(beforeFolder);
  cleanup.add(beforeServer.close);
  return { ...plan, nothing: false, beforeOrigin: beforeServer.url, afterOrigin: await servedAfter(context) };
}

async function planFromUrl(context, options, scope) {
  const { config, headers } = context;
  const beforeOrigin = config.before.url.replace(/\/$/, '');
  const pages = options.pages || await sitePages(config, { headers });
  return {
    nothing: false, description: beforeOrigin, pages, direct: [], shared: false, changedFiles: [], scope,
    beforeOrigin, afterOrigin: await servedAfter(context),
  };
}

async function planFromBaseline(context, options) {
  const { config, headers, log } = context;
  const meta = readMeta(config);
  if (!meta) {
    throw new Error('There is no baseline to compare against. Run "node check.mjs snapshot" before you start a change, then review.');
  }
  // Sections are matched by key, so both versions must have been cut the same way.
  const requested = options.scope;
  if (requested !== undefined && (meta.scope || null) !== requested) {
    const saved = meta.scope ? `for "${meta.scope}"` : 'for whole pages';
    throw new Error(`The baseline was saved ${saved}. Save one for this scope first: snapshot --scope "${requested}"`);
  }
  if (config.target.url && options.wait) {
    const outcome = await waitForRebuild(config, { baselineFingerprint: meta.fingerprint, headers });
    log(REBUILD_MESSAGES[outcome](config.waitMinutes));
  }
  const pages = options.pages || await sitePages(config, { headers });
  return {
    nothing: false, description: `baseline saved ${new Date(meta.taken).toLocaleString()}`, pages, direct: [], shared: false,
    changedFiles: [], scope: meta.scope || null, beforeOrigin: null, afterOrigin: await servedAfter(context),
  };
}

const REBUILD_MESSAGES = {
  rebuilt: () => 'Rebuilt site is live and stable.',
  'still-changing': minutes => `Site was still changing after ${minutes} minutes; checking it as it is now.`,
  unchanged: minutes => `Home page did not change in ${minutes} minutes; the rebuild may not have deployed. Checking anyway.`,
};
