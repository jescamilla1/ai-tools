// Which pages a site has, whether it is a folder or a running server, and whether a
// running site has been rebuilt.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { serveFolder } from '../core/serve.mjs';
import { pagesInSitemap, toPagePath } from '../core/project.mjs';
import { unmangle } from '../core/args.mjs';

// How often `waitForRebuild` looks at the home page.
export const REBUILD_POLL_MS = 15_000;
// The home page must read the same this many times in a row before a rebuild counts as finished.
const STABLE_READS = 2;
const MS_PER_MINUTE = 60_000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Fetch a URL as text. Never throws: a network failure is status 0.
 * @returns {Promise<{ status: number, text: string }>}
 */
export async function fetchText(url, headers = {}) {
  try {
    const response = await fetch(url, { headers, redirect: 'follow' });
    return { status: response.status, text: await response.text() };
  } catch (error) {
    return { status: 0, text: String(error) };
  }
}

/**
 * Start serving the site under test and say where it is.
 * A folder is served locally; a URL is used as it is.
 * @returns {Promise<{ origin: string, close: () => void }>}
 */
export async function openSite(config) {
  if (config.target.url) return { origin: config.target.url, close() {} };
  const server = await serveFolder(config.target.dir);
  return { origin: server.url, close: server.close };
}

/**
 * A page as typed on the command line (`about.html`, `/about`, or a full URL) as a path.
 * `about/index.html` becomes `/about/`.
 */
export function pageFromArgument(text) {
  return toPagePath(unmangle(text.replace(/^https?:\/\/[^/]+/, '')));
}

/** True for a path that is a web page: a folder address, `.html`, or no extension. */
export function isPagePath(pagePath) {
  const last = pagePath.split('/').pop();
  return last === '' || !last.includes('.') || /\.html?$/i.test(last);
}

/**
 * The pages to check: the config's list, or the pages in the site's sitemap.xml.
 * Sitemap entries that are not web pages (feeds, PDFs, nested sitemaps) are left out.
 * A folder's own 404.html is added, since it is a page worth checking. A site with no
 * sitemap is its home page.
 *
 * @param {object} config
 * @param {{ headers?: object }} options Request headers for a remote site.
 * @returns {Promise<string[]>} Paths starting with "/".
 */
export async function sitePages(config, { headers = {} } = {}) {
  if (Array.isArray(config.pages)) return config.pages.map(page => (page.startsWith('/') ? page : '/' + page));

  const remote = Boolean(config.target.url);
  const pages = pagesInSitemap(await readSitemap(config, headers)).filter(isPagePath);
  if (!remote && fs.existsSync(path.join(config.target.dir, '404.html'))) pages.push('/404.html');
  return pages.length ? [...new Set(pages)] : ['/'];
}

async function readSitemap(config, headers) {
  if (config.target.url) return (await fetchText(config.target.url + '/sitemap.xml', headers)).text;
  const file = path.join(config.target.dir, 'sitemap.xml');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

/**
 * Remove the parts of a page that differ on every request, so two reads of an unchanged
 * page hash the same: script nonces, hidden-field values (CSRF tokens) and csrf meta tags.
 */
export function stripVolatile(html) {
  return html
    .replace(/\snonce=("[^"]*"|'[^']*')/gi, '')
    .replace(/(<input\b[^>]*\btype=["']?hidden["']?[^>]*?)\svalue=("[^"]*"|'[^']*')/gi, '$1')
    .replace(/(<input\b[^>]*?)\svalue=("[^"]*"|'[^']*')([^>]*\btype=["']?hidden["']?)/gi, '$1$3')
    .replace(/(<meta\b[^>]*\bname=["']?(?:csrf|_csrf|csrf-token|xsrf-token)[^>]*?)\scontent=("[^"]*"|'[^']*')/gi, '$1')
    .replace(/(<meta\b[^>]*?)\scontent=("[^"]*"|'[^']*')([^>]*\bname=["']?(?:csrf|_csrf|csrf-token|xsrf-token)["']?)/gi, '$1$3');
}

/**
 * A fingerprint of a running site's home page, or null if it cannot be read.
 * @returns {Promise<string | null>}
 */
export async function fingerprintOf(origin, headers = {}) {
  const { status, text } = await fetchText(origin + '/', headers);
  if (status < 200 || status >= 400) return null;
  return crypto.createHash('sha1').update(stripVolatile(text)).digest('hex');
}

/**
 * Hold until a running site has changed from the baseline and then stopped changing, so a
 * review does not capture a half-finished rebuild.
 *
 * @param {object} config
 * @param {{ baselineFingerprint: string | null, headers?: object }} options
 * @returns {Promise<'rebuilt' | 'still-changing' | 'unchanged'>}
 *   'rebuilt': changed and then stable. 'still-changing': it changed but never settled.
 *   'unchanged': the home page never differed from the baseline within the time allowed.
 */
export async function waitForRebuild(config, { baselineFingerprint, headers = {} }) {
  const deadline = Date.now() + config.waitMinutes * MS_PER_MINUTE;
  let previous = null;
  let stableReads = 0;
  let changed = !baselineFingerprint;
  while (Date.now() < deadline) {
    const current = await fingerprintOf(config.target.url, headers);
    if (current && baselineFingerprint && current !== baselineFingerprint) changed = true;
    stableReads = current && current === previous ? stableReads + 1 : 0;
    previous = current;
    if (changed && stableReads >= STABLE_READS) return 'rebuilt';
    await sleep(REBUILD_POLL_MS);
  }
  return changed ? 'still-changing' : 'unchanged';
}
