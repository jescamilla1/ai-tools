// Shared by check.mjs and hook.mjs: find the project's config and fingerprint its UI files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const NAMES = ['site-check.config.json', path.join('.claude', 'site-check.config.json')];

// Looks in the start folder and its parents, then one level down (for a workspace that holds the site in a subfolder).
export function findConfig(start = process.cwd()) {
  for (let d = path.resolve(start); ; d = path.dirname(d)) {
    for (const n of NAMES) { const p = path.join(d, n); if (fs.existsSync(p)) return p; }
    if (path.dirname(d) === d) break;
  }
  try {
    for (const e of fs.readdirSync(start, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === 'node_modules') continue;
      for (const n of NAMES) { const p = path.join(start, e.name, n); if (fs.existsSync(p)) return p; }
    }
  } catch { }
  return null;
}

export function loadConfig(start) {
  const file = findConfig(start);
  if (!file) return null;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const root = path.basename(path.dirname(file)) === '.claude' ? path.dirname(path.dirname(file)) : path.dirname(file);
  const target = raw.target || { dir: '.' };
  const rel = (p, fallback) => path.resolve(root, p || fallback);
  return {
    file, root,
    name: raw.name || path.basename(root),
    target: target.url ? { url: target.url.replace(/\/$/, '') } : { dir: rel(target.dir, '.') },
    before: raw.before || (target.url ? 'snapshot' : 'git'),   // 'git' | 'snapshot' | { url }
    pages: raw.pages || 'sitemap',                              // 'sitemap' | ['/', '/about.html']
    widths: raw.widths || [1280, 375],
    init: raw.init || '',                                       // JS run in every page before its own scripts
    headersEnv: raw.headersEnv || 'SITE_CHECK_HEADERS',         // env var holding JSON of extra request headers
    watch: new RegExp(raw.watch || '\\.(html?|css|scss|less|js|jsx|ts|tsx|vue|svelte|cfm|cfc|php|erb|twig|njk|svg|png|jpe?g|webp)$', 'i'),
    scope: raw.scope || null,                                   // CSS selector: review only these elements
    ignore: raw.ignore || [],                                   // CSS selectors hidden before capture (ads, rotating content, timestamps)
    phoneUserAgent: raw.phoneUserAgent ?? true,                 // send a phone user agent at widths under 500
    waitMinutes: raw.waitMinutes ?? 30,
    checks: rel(raw.checks, '.claude/site-check/checks'),
    out: rel(raw.out, '.claude/site-check/out'),
  };
}

// Changes whenever a watched file is added, removed or edited. Commits alone do not change it.
export function uiFingerprint(cfg) {
  let files = [];
  try { files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: cfg.root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n'); } catch { return null; }
  const h = crypto.createHash('sha1'); let n = 0;
  for (const f of files) {
    if (!f || !cfg.watch.test(f)) continue;
    try { const s = fs.statSync(path.join(cfg.root, f)); h.update(`${f}:${s.size}:${Math.round(s.mtimeMs)}\n`); n++; } catch { }
  }
  return n ? h.digest('hex') : null;
}

export const stampFile = cfg => path.join(cfg.out, 'last-check.json');
