// A project's page-review configuration: where the site is, which pages to check, and
// whether its UI files have changed since the last check.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const CONFIG_NAMES = ['page-review.config.json', path.join('.claude', 'page-review.config.json')];
const DEFAULT_WATCH = '\\.(html?|css|scss|less|js|jsx|ts|tsx|vue|svelte|cfm|cfc|php|erb|twig|njk|svg|png|jpe?g|webp)$';

/**
 * Find the config file for a folder. Looks in the folder and its parents, then one level
 * down, for a workspace that keeps the site in a subfolder.
 * @returns {string | null} Path to the config file.
 */
export function findConfig(start = process.cwd()) {
  const from = path.resolve(start);
  for (let dir = from; ; dir = path.dirname(dir)) {
    const found = configIn(dir);
    if (found) return found;
    if (path.dirname(dir) === dir) break;
  }
  let entries = [];
  try { entries = fs.readdirSync(from, { withFileTypes: true }); } catch { /* unreadable folder: nothing below it */ }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'node_modules') continue;
    const found = configIn(path.join(from, entry.name));
    if (found) return found;
  }
  return null;
}

function configIn(dir) {
  return CONFIG_NAMES.map(name => path.join(dir, name)).find(file => fs.existsSync(file)) || null;
}

/**
 * Load a project's config with defaults filled in and paths made absolute.
 * @returns {Config | null} null when the project has no config file.
 *
 * @typedef {object} Config
 * @property {string} file    The config file.
 * @property {string} root    Project folder (the folder holding the config, or holding its .claude folder).
 * @property {string} name    Display name.
 * @property {{ url: string } | { dir: string }} target   A running site, or a folder of files.
 * @property {'git' | 'snapshot' | { url: string }} before   What a review compares against.
 * @property {'sitemap' | string[]} pages
 * @property {number[]} widths
 * @property {string | null} scope      CSS selector: review only these elements.
 * @property {string[]} ignore          CSS selectors removed before capture.
 * @property {string} init              JavaScript run before each page's own scripts.
 * @property {boolean} phoneUserAgent   Send a phone user agent at phone widths.
 * @property {number} waitMinutes       How long `review --wait` holds for a rebuild.
 * @property {RegExp} watch             Files that count as UI for the hook.
 * @property {string} headersEnv        Environment variable holding JSON request headers.
 * @property {string} checks            Folder of page-specific behaviour checks.
 * @property {string} out               Folder for baselines, captures and reports.
 */
export function loadConfig(start) {
  const file = findConfig(start);
  if (!file) return null;

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const configDir = path.dirname(file);
  const root = path.basename(configDir) === '.claude' ? path.dirname(configDir) : configDir;
  const inRoot = (value, fallback) => path.resolve(root, value || fallback);
  const target = raw.target || { dir: '.' };
  const remote = Boolean(target.url);

  return {
    file,
    root,
    name: raw.name || path.basename(root),
    target: remote ? { url: target.url.replace(/\/$/, '') } : { dir: inRoot(target.dir, '.') },
    before: raw.before || (remote ? 'snapshot' : 'git'),
    pages: raw.pages || 'sitemap',
    widths: raw.widths || [1280, 375],
    scope: raw.scope || null,
    ignore: raw.ignore || [],
    init: raw.init || '',
    phoneUserAgent: raw.phoneUserAgent ?? true,
    waitMinutes: raw.waitMinutes ?? 30,
    watch: new RegExp(raw.watch || DEFAULT_WATCH, 'i'),
    headersEnv: raw.headersEnv || 'PAGE_REVIEW_HEADERS',
    checks: inRoot(raw.checks, '.claude/page-review/checks'),
    out: inRoot(raw.out, '.claude/page-review/out'),
  };
}

/** Request headers from the environment variable the config names, or {}. Keeps credentials out of files. */
export function extraHeaders(config) {
  const value = process.env[config.headersEnv];
  if (!value) return {};
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${config.headersEnv} is not valid JSON.`);
  }
}

// A folder walk stops after this many files, so a project with a huge tree and no git
// repository cannot hang the hook that runs when Claude finishes a turn.
const MAX_WALKED_FILES = 20_000;
const GIT_LISTING_BYTES = 64 * 1024 * 1024;

/**
 * A value that changes whenever a watched file is added, removed or edited.
 * Built from size and modified time, so a commit alone does not change it.
 * Files come from git inside a repository and from a folder walk elsewhere.
 * @returns {string | null} null when nothing is watched.
 */
export function uiFingerprint(config) {
  const files = listProjectFiles(config);
  const hash = crypto.createHash('sha1');
  let watched = 0;
  for (const file of files) {
    if (!config.watch.test(file)) continue;
    try {
      const stat = fs.statSync(path.join(config.root, file));
      hash.update(`${file}:${stat.size}:${Math.round(stat.mtimeMs)}\n`);
      watched++;
    } catch { /* listed but deleted from disk */ }
  }
  return watched ? hash.digest('hex') : null;
}

/** Project files relative to the root: tracked and not-ignored files from git, or a folder walk. */
function listProjectFiles(config) {
  try {
    // -z separates names with NUL, so names with spaces or non-ASCII letters are not quoted.
    const listing = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
      cwd: config.root,
      encoding: 'utf8',
      maxBuffer: GIT_LISTING_BYTES,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return listing.split('\0').filter(Boolean);
  } catch {
    return walkProject(config);
  }
}

/** Every file under the project, skipping .git, node_modules, dot-folders and the output folder. */
function walkProject(config) {
  const found = [];
  const walk = folder => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (found.length >= MAX_WALKED_FILES) return;
      const full = path.join(folder, entry.name);
      if (!entry.isDirectory()) {
        found.push(path.relative(config.root, full).split(path.sep).join('/'));
      } else if (!entry.name.startsWith('.') && entry.name !== 'node_modules' && full !== config.out) {
        walk(full);
      }
    }
  };
  try { walk(config.root); } catch { /* unreadable folder: fingerprint what was found */ }
  return found;
}

const stampFile = config => path.join(config.out, 'last-check.json');

/** The fingerprint recorded at the last check, or null if none was recorded. */
export function readStamp(config) {
  try {
    return JSON.parse(fs.readFileSync(stampFile(config), 'utf8')).fingerprint;
  } catch {
    return null;
  }
}

/** Record that the current UI files have been checked. */
export function writeStamp(config, note) {
  const fingerprint = uiFingerprint(config);
  if (!fingerprint) return;
  fs.mkdirSync(config.out, { recursive: true });
  fs.writeFileSync(stampFile(config), JSON.stringify({ fingerprint, at: new Date().toISOString(), note }));
}

/** `about/index.html` -> `/about/`, `faq.html` -> `/faq.html`. */
export function toPagePath(file) {
  const slashed = '/' + file.replace(/\\/g, '/').replace(/^\/+/, '');
  return slashed.endsWith('/index.html') ? slashed.slice(0, -'index.html'.length) : slashed;
}

/** A page path as a safe file-name fragment: `/groundwork/tools/` -> `groundwork-tools`, `/` -> `home`. */
export function slugOf(pagePath) {
  const trimmed = pagePath.replace(/^\/|\/$/g, '').replace(/\.html?$/, '');
  return trimmed.replace(/[^a-z0-9]+/gi, '-') || 'home';
}

/** Page paths listed in sitemap XML. */
export function pagesInSitemap(xml) {
  const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => {
    try {
      return new URL(match[1].trim()).pathname;
    } catch {
      return null;
    }
  });
  return [...new Set(paths.filter(Boolean))];
}
