#!/usr/bin/env node
// site-check: before/after review and page audit in headless Chrome over the DevTools Protocol.
// No dependencies (Node 22+, Chrome or Edge). Reads site-check.config.json from the project.
//
//   node check.mjs review [--base <git ref>] [--pages /a,/b] [--wait]
//   node check.mjs snapshot [--pages /a,/b]     save the current site as the baseline for later reviews
//   node check.mjs audit <page>
//   node check.mjs render review|audit          rebuild the report page from data.json and notes.json
//   node check.mjs skip                         mark the current UI files as checked without running
//
// Exit code: 0 clean, 1 problems found, 2 could not run.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn, execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig, uiFingerprint, stampFile } from './config.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [mode, ...rest] = process.argv.slice(2);
const flag = name => { const i = rest.indexOf('--' + name); return i >= 0 ? (rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[i + 1] : true) : null; };
const positional = rest.filter((a, i) => !a.startsWith('--') && !((rest[i - 1] || '').startsWith('--') && !['--wait'].includes(rest[i - 1])));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const read = f => fs.readFileSync(path.join(HERE, f), 'utf8');
const die = msg => { console.error(msg); process.exit(2); };
if (!['review', 'snapshot', 'audit', 'render', 'skip'].includes(mode)) die('usage: node check.mjs review [--base ref] [--pages a,b] [--wait] | snapshot | audit <page> | render review|audit | skip');

const cfg = loadConfig(process.cwd());
if (!cfg) die('No site-check.config.json found in this folder, its parents, or its subfolders. See the README for a starter config.');
const ROOT = cfg.root, REMOTE = !!cfg.target.url;
let SCOPE = typeof flag('scope') === 'string' ? flag('scope') : cfg.scope || null; // CSS selector: review only these elements
// JS applied to the current version after it loads, to simulate a change. For testing the tool against sites you cannot edit.
const MUTATE = typeof flag('mutate') === 'string' ? fs.readFileSync(flag('mutate'), 'utf8') : null;
const applyMutation = async () => { if (!MUTATE) return; const r = await cdp('Runtime.evaluate', { expression: '(async()=>{' + MUTATE + '})()', awaitPromise: true }); if (r?.exceptionDetails) console.log('  --mutate script failed: ' + String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).split(/\r?\n/)[0]); await sleep(400); };
const stamp = note => { const fp = uiFingerprint(cfg); if (fp) { fs.mkdirSync(cfg.out, { recursive: true }); fs.writeFileSync(stampFile(cfg), JSON.stringify({ fingerprint: fp, at: new Date().toISOString(), note })); } };
const relOut = p => path.relative(process.cwd(), p).replace(/\\/g, '/');

// ---------------------------------------------------------------- report
function render(which) {
  const out = path.join(cfg.out, which);
  const data = JSON.parse(fs.readFileSync(path.join(out, 'data.json'), 'utf8'));
  const notesFile = path.join(out, 'notes.json');
  data.notes = fs.existsSync(notesFile) ? JSON.parse(fs.readFileSync(notesFile, 'utf8')) : {};
  if (which === 'audit') data.issues = [...(data.notes.issues || []).map(i => ({ rule: 'review', count: 1, where: [], viewports: [], img: null, ...i, source: 'review' })), ...data.issues];
  // The page title names the project, so several reports can be told apart.
  const name = String(data.project || cfg.name).replace(/[&<>]/g, '').replace(/\s*\(.*\)\s*$/, '');
  const html = read(`template-${which}.html`).replace(/<title>[^<]*<\/title>/, `<title>${name} ${which === 'audit' ? 'Audit' : 'Review'}</title>`);
  fs.writeFileSync(path.join(out, 'index.html'), html.replace('/*DATA*/null', () => JSON.stringify(data).replace(/</g, '\\u003c')));
  return path.join(out, 'index.html');
}
if (mode === 'render') { console.log('report: ' + relOut(render(positional[0] || 'review'))); process.exit(0); }
if (mode === 'skip') { stamp('skipped'); console.log('Marked the current UI files as checked.'); process.exit(0); }

// ---------------------------------------------------------------- static server
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.csv': 'text/csv; charset=utf-8', '.pdf': 'application/pdf' };
function serve(root) {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { p = '/'; }
      let file = path.join(root, p);
      if (!file.startsWith(root) || p.split('/').some(s => s.startsWith('.'))) file = null;
      if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) {
        if (!p.endsWith('/')) { res.writeHead(301, { Location: p + '/' }); return res.end(); }
        file = path.join(file, 'index.html');
      }
      if (!file || !fs.existsSync(file)) { const nf = path.join(root, '404.html'); res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.existsSync(nf) ? fs.readFileSync(nf) : 'Not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    }).listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
  });
}

// ---------------------------------------------------------------- pages and the remote site
let extraHeaders = {};
try { if (process.env[cfg.headersEnv]) extraHeaders = JSON.parse(process.env[cfg.headersEnv]); } catch { die(`${cfg.headersEnv} is not valid JSON.`); }
const getText = async url => { try { const r = await fetch(url, { headers: extraHeaders, redirect: 'follow' }); return { status: r.status, text: await r.text() }; } catch (e) { return { status: 0, text: String(e) }; } };
const slashes = s => s.split('\\').join('/');
const unmangle = a => { const exe = slashes(process.env.EXEPATH || '').replace(/\/(bin|usr\/bin|cmd)$/i, ''); const s = slashes(a); return exe && s.toLowerCase().startsWith(exe.toLowerCase() + '/') ? s.slice(exe.length) : a; };
const toPagePath = file => { file = unmangle(file); const f = '/' + file.replace(/\\/g, '/').replace(/^\/+/, ''); return f.endsWith('/index.html') ? f.slice(0, -10) : f; };
const slug = p => p.replace(/^\/|\/$/g, '').replace(/\.html?$/, '').replace(/[^a-z0-9]+/gi, '-') || 'home';
async function sitePages() {
  if (Array.isArray(cfg.pages)) return cfg.pages.map(p => (p.startsWith('/') ? p : '/' + p));
  let xml = '';
  if (REMOTE) xml = (await getText(cfg.target.url + '/sitemap.xml')).text; else { const f = path.join(cfg.target.dir, 'sitemap.xml'); if (fs.existsSync(f)) xml = fs.readFileSync(f, 'utf8'); }
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => { try { return new URL(m[1].trim()).pathname; } catch { return null; } }).filter(Boolean);
  if (!REMOTE && fs.existsSync(path.join(cfg.target.dir, '404.html'))) locs.push('/404.html');
  return locs.length ? [...new Set(locs)] : ['/'];
}
const pagesArg = () => (typeof flag('pages') === 'string' ? flag('pages').split(/[,;]/).map(p => unmangle(p.trim())).filter(Boolean).map(p => (p.startsWith('/') ? p : '/' + p)) : null);
const fingerprintOf = async origin => { const r = await getText(origin + '/'); return r.status >= 200 && r.status < 400 ? crypto.createHash('sha1').update(r.text).digest('hex') : null; };

// ---------------------------------------------------------------- browser
const chromePath = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && fs.existsSync(p));
if (!chromePath) die('Chrome or Edge not found. Set CHROME_PATH.');
const cleanups = [];
const finish = async code => { for (const c of cleanups.reverse()) try { c(); } catch { } await sleep(300); process.exit(code); };
let cdp, evalJS, events = [];
async function startBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'site-check-'));
  const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
  cleanups.push(() => { try { chrome.kill(); } catch { } setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { } }, 200); });
  let port;
  for (let i = 0; i < 60 && !port; i++) { await sleep(200); try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim(); } catch { } }
  if (!port) { console.error('Chrome did not start.'); await finish(2); }
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  cleanups.push(() => ws.close());
  let seq = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) pending.get(m.id)?.(m.result ?? m.error); else events.push(m); };
  // If the browser dies or stops answering, stop with a message; never hang.
  let closing = false; cleanups.push(() => { closing = true; });
  const lost = why => { if (closing) return; console.error(`Browser ${why}. Nothing was changed; run the command again.`); process.exit(2); };
  chrome.on('exit', () => lost('closed unexpectedly')); ws.onclose = () => lost('connection closed');
  cdp = (method, params = {}) => new Promise(res => { const id = ++seq; const t = setTimeout(() => lost(`did not answer ${method} within 3 minutes`), 180000); pending.set(id, r => { clearTimeout(t); res(r); }); ws.send(JSON.stringify({ id, method, params })); });
  evalJS = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value;
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Log.enable');
  if (Object.keys(extraHeaders).length) await cdp('Network.setExtraHTTPHeaders', { headers: extraHeaders });
  // Runs in every page before its own scripts: the project's init snippet (for example, answering a cookie
  // banner so it does not cover content) and the definition of the page's top-level blocks.
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `
try{${cfg.init}}catch(e){}
window.__scope=${JSON.stringify(SCOPE)};
window.__blocks=()=>{const vis=e=>{const r=e.getBoundingClientRect();return r.height>4&&r.width>0&&!['SCRIPT','STYLE','NOSCRIPT','LINK'].includes(e.tagName)&&getComputedStyle(e).position!=='fixed'};
  const kids=e=>[...e.children].filter(vis);let list;
  if(window.__scope){list=[...document.querySelectorAll(window.__scope)].filter(vis)}
  else{const c=[...document.querySelectorAll('header, main > *, body > section, body > article, footer')].filter(vis);list=c.filter(e=>!c.some(o=>o!==e&&o.contains(e)));
    // No landmarks: walk down from body until there is more than one block.
    if(list.length<2){list=[document.body];for(let d=0;d<6&&list.length===1;d++){const k=kids(list[0]);if(!k.length)break;list=k}}
    // Split very tall blocks into their children so a change is narrowed to a part of the page.
    for(let d=0;d<3;d++)list=list.flatMap(e=>{const k=kids(e);return e.getBoundingClientRect().height>2400&&k.length>1?k:[e]})}
  const seen={};
  return list.map(e=>{let k=(e.id||e.tagName.toLowerCase()).replace(/[^a-zA-Z0-9_-]+/g,'-');seen[k]=(seen[k]||0)+1;if(seen[k]>1)k+='-'+seen[k];return{el:e,key:k}})};` });
}
const motion = v => cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: v }] });
// Phone widths also send a phone user agent, because some sites choose their mobile layout by user agent and not by width.
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
let currentW = 1280;
const viewport = async w => { currentW = w; await cdp('Emulation.setUserAgentOverride', { userAgent: w < 500 && cfg.phoneUserAgent ? PHONE_UA : '' }); return cdp('Emulation.setDeviceMetricsOverride', { width: w, height: w < 500 ? 812 : w < 1000 ? 1024 : 800, deviceScaleFactor: 1, mobile: w < 500 }); };
const hideIgnored = () => (cfg.ignore.length ? evalJS(`document.querySelectorAll(${JSON.stringify(cfg.ignore.join(','))}).forEach(e=>e.style.setProperty('display','none','important'));true`) : null);
const scaleFor = w => (w < 500 ? 2 : 1);
async function load(url) {
  events = [];
  await cdp('Page.navigate', { url });
  for (let i = 0; i < 300 && !events.some(e => e.method === 'Page.loadEventFired'); i++) await sleep(100);
  await sleep(350);
  // The width that was asked for. On a phone viewport the browser widens innerWidth to fit overflowing content, which would hide the overflow.
  await evalJS(`window.__w=${currentW};true`);
  await hideIgnored();
  // Load lazy images and trigger scroll-revealed content, then return to the top.
  await evalJS(`(async()=>{document.querySelectorAll('img[loading=lazy]').forEach(i=>i.loading='eager');
    for(let y=0;y<document.documentElement.scrollHeight;y+=600){scrollTo(0,y);await new Promise(r=>setTimeout(r,35));}
    await Promise.all([...document.images].map(i=>i.complete?0:new Promise(r=>{i.onload=i.onerror=r;setTimeout(r,3000)})));
    scrollTo(0,0);await new Promise(r=>setTimeout(r,250));return true})()`);
  await hideIgnored(); // again, for elements that arrived late
  const doc = events.find(e => e.method === 'Network.responseReceived' && e.params.type === 'Document');
  return doc ? doc.params.response.status : 0;
}
function problemsSeen() {
  const urls = new Map(events.filter(e => e.method === 'Network.requestWillBeSent').map(e => [e.params.requestId, e.params.request.url]));
  const short = u => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };
  const errors = events.filter(e => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error' && e.params.entry.source !== 'network'))
    .map(e => (e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text || e.params.entry?.text || e.params.args?.map(a => a.value ?? a.description).join(' ') || 'error').split('\n')[0]);
  const failed = [
    ...events.filter(e => e.method === 'Network.responseReceived' && e.params.response.status >= 400 && e.params.type !== 'Document' && !/favicon\.ico$/.test(e.params.response.url)).map(e => `${e.params.response.status} ${short(e.params.response.url)}`),
    ...events.filter(e => e.method === 'Network.loadingFailed' && !e.params.canceled).map(e => `${e.params.errorText} ${short(urls.get(e.params.requestId) || '')}`),
  ];
  return { errors: [...new Set(errors)], failed: [...new Set(failed)], requests: new Set(urls.values()).size };
}
const blockList = () => evalJS(`JSON.stringify(window.__blocks().map(b=>{const r=b.el.getBoundingClientRect();return{key:b.key,label:(b.el.querySelector('h1,h2')?.textContent||b.key).trim().replace(/\\s+/g,' ').slice(0,60),y:Math.max(0,Math.round(r.top+scrollY)),h:Math.round(r.height)}}))`).then(s => JSON.parse(s || '[]')
  // A block that is still very tall is cut into bands, so a change is narrowed down and no capture is unreadably long.
  .flatMap(b => (b.h > 3000 ? Array.from({ length: Math.ceil(b.h / 1500) }, (_, i) => ({ key: `${b.key}@${i + 1}`, label: `${b.label} (part ${i + 1})`, y: b.y + i * 1500, h: Math.min(1500, b.h - i * 1500) })) : [b])));
async function capture(y, w, h, scale, format, x = 0) {
  const r = await cdp('Page.captureScreenshot', { format, ...(format === 'jpeg' ? { quality: 74 } : {}), captureBeyondViewport: true, clip: { x, y, width: w, height: Math.max(1, Math.min(h, 5000)), scale } });
  return Buffer.from(r.data, 'base64');
}

// ---------------------------------------------------------------- image comparison
function decodePng(buf) {
  let p = 8, w, h, type, idat = [];
  while (p < buf.length) { const len = buf.readUInt32BE(p), t = buf.toString('ascii', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len); if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); type = d[9]; if (d[8] !== 8) return null; } else if (t === 'IDAT') idat.push(d); p += 12 + len; }
  const bpp = type === 6 ? 4 : type === 2 ? 3 : 0; if (!bpp) return null;
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], s = y * (stride + 1) + 1, o = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[o + x - bpp] : 0, b = y ? out[o - stride + x] : 0, c = x >= bpp && y ? out[o - stride + x - bpp] : 0;
      let v = raw[s + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[o + x] = v & 255;
    }
  }
  return { w, h, bpp, data: out };
}
// Share of pixels that differ visibly. pct is null when the two captures are different sizes.
function pixelDiff(bufA, bufB) {
  const a = decodePng(bufA), b = decodePng(bufB);
  if (!a || !b || a.w !== b.w || a.h !== b.h) return { differs: true, pct: null };
  let n = 0; const total = a.w * a.h;
  for (let i = 0, j = 0, k = 0; k < total; k++, i += a.bpp, j += b.bpp) if (Math.abs(a.data[i] - b.data[j]) > 28 || Math.abs(a.data[i + 1] - b.data[j + 1]) > 28 || Math.abs(a.data[i + 2] - b.data[j + 2]) > 28) n++;
  return { differs: n > 120, pct: +(n / total * 100).toFixed(2) };
}

// ---------------------------------------------------------------- one page, one width, one version
const probe = () => read('review-probe.js');
async function snapLive(origin, page, w, current = false) {
  await viewport(w); await motion('reduce');
  const status = await load(origin + page);
  if (current) await applyMutation();
  const blocks = await blockList();
  for (const b of blocks) { b.png = await capture(b.y, w, b.h, 1, 'png'); b.jpg = await capture(b.y, w, b.h, scaleFor(w), 'jpeg'); b.hash = crypto.createHash('sha1').update(b.png).digest('hex'); }
  const measured = await evalJS(`(${probe()})()`);
  return { status, blocks, measured, ...problemsSeen() };
}
const baseDir = () => path.join(cfg.out, 'baseline');
function snapStored(page, w) {
  const f = path.join(baseDir(), `${slug(page)}-${w}.json`);
  if (!fs.existsSync(f)) return null;
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const b of s.blocks) { b.png = fs.readFileSync(path.join(baseDir(), b.file + '.png')); b.jpg = fs.readFileSync(path.join(baseDir(), b.file + '.jpg')); }
  return s;
}
function storeSnap(page, w, s) {
  const blocks = s.blocks.map(b => { const file = `${slug(page)}-${w}-${b.key}`; fs.writeFileSync(path.join(baseDir(), file + '.png'), b.png); fs.writeFileSync(path.join(baseDir(), file + '.jpg'), b.jpg); return { key: b.key, label: b.label, y: b.y, h: b.h, hash: b.hash, file }; });
  fs.writeFileSync(path.join(baseDir(), `${slug(page)}-${w}.json`), JSON.stringify({ status: s.status, blocks, measured: s.measured, errors: s.errors, failed: s.failed }));
}

// ---------------------------------------------------------------- snapshot
async function snapshot() {
  const pages = pagesArg() || await sitePages();
  let origin = cfg.target.url;
  if (!REMOTE) { const s = await serve(cfg.target.dir); cleanups.push(s.close); origin = s.url; }
  await startBrowser();
  if (!pagesArg()) fs.rmSync(baseDir(), { recursive: true, force: true });
  fs.mkdirSync(baseDir(), { recursive: true });
  let n = 0;
  for (const page of pages) for (const w of cfg.widths) { const s = await snapLive(origin, page, w); if (s.status >= 400) { console.log(`  ${page} returned ${s.status}, not saved`); break; } storeSnap(page, w, s); n++; }
  fs.writeFileSync(path.join(baseDir(), 'meta.json'), JSON.stringify({ taken: new Date().toISOString(), origin, fingerprint: await fingerprintOf(origin), pages, scope: SCOPE }));
  stamp('snapshot');
  console.log(`Baseline saved: ${pages.length} page${pages.length > 1 ? 's' : ''} at ${cfg.widths.join(' and ')} wide (${n} captures) from ${REMOTE ? origin : 'the working folder'}.`);
  return 0;
}

// ---------------------------------------------------------------- review
// Holds until the remote site stops matching the baseline and then stops changing, so a review does not capture a half-finished rebuild.
async function waitForRebuild() {
  let meta = null; try { meta = JSON.parse(fs.readFileSync(path.join(baseDir(), 'meta.json'), 'utf8')); } catch { }
  const origin = cfg.target.url, deadline = Date.now() + cfg.waitMinutes * 60000;
  let last = null, stable = 0, changed = !meta?.fingerprint;
  while (Date.now() < deadline) {
    const fp = await fingerprintOf(origin);
    if (fp && meta?.fingerprint && fp !== meta.fingerprint) changed = true;
    stable = fp && fp === last ? stable + 1 : 0; last = fp;
    if (changed && stable >= 2) return console.log('Rebuilt site is live and stable.');
    await sleep(15000);
  }
  console.log(changed ? `Site was still changing after ${cfg.waitMinutes} minutes; checking it as it is now.` : `Home page did not change in ${cfg.waitMinutes} minutes; the rebuild may not have deployed. Checking anyway.`);
}

async function review() {
  const out = path.join(cfg.out, 'review');
  fs.rmSync(path.join(out, 'img'), { recursive: true, force: true }); fs.rmSync(path.join(out, 'sheets'), { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'img'), { recursive: true }); fs.mkdirSync(path.join(out, 'sheets'), { recursive: true });
  const started = Date.now();
  const useGit = cfg.before === 'git' && !REMOTE, useUrl = typeof cfg.before === 'object' && cfg.before.url;
  let baseDesc, changedFiles = [], shared = false, direct = [], beforeOrigin = null, afterOrigin = cfg.target.url, pages = pagesArg();

  if (useGit) {
    const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
    let base = typeof flag('base') === 'string' ? flag('base') : null;
    if (!base) { const dirty = git('status', '--porcelain') !== ''; let ahead = 0; try { ahead = Number(git('rev-list', '--count', '@{u}..HEAD')); } catch { } base = dirty ? 'HEAD' : ahead ? '@{u}' : 'HEAD~1'; }
    if (!/^[\w@{}~^./-]+$/.test(base)) die('Unsupported ref: ' + base);
    baseDesc = `${base} (${git('log', '-1', '--format=%h %s', base)})`;
    changedFiles = [...new Set([...git('diff', '--name-only', base).split('\n'), ...git('ls-files', '-o', '--exclude-standard').split('\n')].filter(Boolean))];
    const siteRel = path.relative(ROOT, cfg.target.dir).replace(/\\/g, '/');
    const inSite = changedFiles.filter(f => !siteRel || f.startsWith(siteRel + '/')).map(f => (siteRel ? f.slice(siteRel.length + 1) : f));
    const all = await sitePages();
    direct = inSite.filter(f => /\.html?$/.test(f) && fs.existsSync(path.join(cfg.target.dir, f))).map(toPagePath).filter(p => !/^\/\./.test(p));
    shared = inSite.some(f => /\.(css|js|mjs|svg|png|jpe?g|webp|avif|woff2?)$/i.test(f));
    pages = pages || (shared ? [...new Set([...direct.filter(p => all.includes(p)), ...all])] : direct.filter(p => all.includes(p) || all.length <= 1));
    if (!pages.length) { stamp('nothing to review'); console.log(`Nothing to review: no page, style or script differs from ${baseDesc}.`); return 0; }
    const beforeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'site-before-'));
    cleanups.push(() => fs.rmSync(beforeRoot, { recursive: true, force: true }));
    execSync(`git archive ${base} | tar -x -C "${beforeRoot}"`, { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    const b = await serve(path.join(beforeRoot, siteRel)), a = await serve(cfg.target.dir); cleanups.push(b.close, a.close);
    beforeOrigin = b.url; afterOrigin = a.url;
  } else {
    pages = pages || await sitePages();
    if (!REMOTE) { const a = await serve(cfg.target.dir); cleanups.push(a.close); afterOrigin = a.url; }
    if (useUrl) { beforeOrigin = cfg.before.url.replace(/\/$/, ''); baseDesc = beforeOrigin; }
    else {
      let meta = null; try { meta = JSON.parse(fs.readFileSync(path.join(baseDir(), 'meta.json'), 'utf8')); } catch { }
      if (!meta) { console.log('No baseline yet, so there is nothing to compare against. Run "snapshot" before starting a change; saving one now from the current site.'); return snapshot(); }
      // Blocks are matched by key, so both sides must be cut the same way.
      if (typeof flag('scope') === 'string' && (meta.scope || null) !== SCOPE) { console.error(`The baseline was saved ${meta.scope ? 'for "' + meta.scope + '"' : 'for whole pages'}. Save one for this scope first: snapshot --scope "${SCOPE}"`); return 2; }
      SCOPE = meta.scope || null;
      baseDesc = `baseline saved ${new Date(meta.taken).toLocaleString()}`;
      if (REMOTE && flag('wait')) await waitForRebuild();
    }
  }
  console.log(`Reviewing ${pages.length} page${pages.length > 1 ? 's' : ''}${SCOPE ? ' (only ' + SCOPE + ')' : ''} against ${baseDesc}${shared ? '. Shared CSS, JS or images changed, so every page is checked.' : '.'}`);
  await startBrowser();

  const generic = read('checks/_generic.js'); const flat = o => Object.entries(o || {});
  let imageBytes = 0, imageCount = 0, newProblems = 0; const counted = new Set(); const IMAGE_LIMIT = 220, BYTE_LIMIT = 52 * 1024 * 1024; // one publish holds 255 files and 64 MB
  const result = [];
  for (const page of pages) {
    const checksFile = path.join(cfg.checks, slug(page) + '.js');
    const entry = { path: page, title: '', isNew: false, direct: direct.includes(page), viewports: [] };
    for (const w of cfg.widths) {
      const b = beforeOrigin ? await snapLive(beforeOrigin, page, w) : snapStored(page, w);
      const a = await snapLive(afterOrigin, page, w, true);
      if (a.status >= 400 && !/404/.test(page)) { entry.viewports.push({ w, missing: true, status: a.status }); continue; }
      const isNew = !b || (b.status >= 400 && !/404/.test(page)); entry.isNew = isNew; entry.title = a.measured.title;

      const keys = isNew ? [] : b.blocks.map(x => x.key); a.blocks.forEach((x, i) => { if (!keys.includes(x.key)) keys.splice(i ? keys.indexOf(a.blocks[i - 1].key) + 1 : 0, 0, x.key); });
      const sections = []; let unchanged = 0;
      const put = (s, side, src) => { if (!src) return null; const o = { h: src.h }; if (imageCount < IMAGE_LIMIT && imageBytes < BYTE_LIMIT) { const name = `${slug(page)}-${w}-${s}-${side}.jpg`; fs.writeFileSync(path.join(out, 'img', name), src.jpg); imageBytes += src.jpg.length; imageCount++; o.img = 'img/' + name; } else o.skipped = true; return o; };
      for (const key of keys) {
        const sb = isNew ? null : b.blocks.find(x => x.key === key), sa = a.blocks.find(x => x.key === key);
        if (sb && sa && sb.hash === sa.hash) { unchanged++; continue; }
        let pct = null;
        if (sb && sa) { const d = pixelDiff(sb.png, sa.png); if (!d.differs) { unchanged++; continue; } pct = d.pct; }
        sections.push({ key, label: (sa || sb).label, state: !sb ? 'added' : !sa ? 'removed' : 'changed', pct, before: put(key, 'before', sb), after: put(key, 'after', sa) });
      }

      const moved = sections.filter(s => s.state === 'changed');
      // Load the current version up to twice more as a fresh visitor. A block that also differs between those loads
      // is dynamic content (a rotating ad, a banner shown once, a timestamp), not the change under review.
      for (let i = 0; i < 2 && moved.some(s => s.state === 'changed'); i++) {
        await cdp('Network.clearBrowserCookies'); await cdp('Network.clearBrowserCache'); await cdp('Storage.clearDataForOrigin', { origin: afterOrigin, storageTypes: 'all' });
        const again = await snapLive(afterOrigin, page, w, true);
        for (const s of moved) { const x = a.blocks.find(k => k.key === s.key), y = again.blocks.find(k => k.key === s.key); if (x && y && x.hash !== y.hash && pixelDiff(x.png, y.png).differs) s.state = 'unstable'; }
      }

      // Computed style and text differences on headings, buttons, sections and form fields.
      const lb = isNew ? {} : b.measured.landmarks, la = a.measured.landmarks; const styleChanges = []; let added = 0, removed = 0;
      for (const [k, props] of flat(la)) { if (!lb[k]) { added++; continue; } for (const [prop, v] of flat(props)) if (lb[k][prop] !== v) styleChanges.push({ el: k, prop, before: lb[k][prop], after: v }); }
      for (const k of Object.keys(lb)) if (!la[k]) removed++;

      // Behaviour: second pass with motion on.
      await motion('no-preference'); await load(afterOrigin + page); await applyMutation();
      let behaviour = {};
      try { behaviour = { ...(await evalJS(`(${generic})()`) || {}) }; if (fs.existsSync(checksFile)) Object.assign(behaviour, await evalJS(`(${fs.readFileSync(checksFile, 'utf8')})()`) || {}); } catch (e) { behaviour.runner = { label: 'Behaviour checks', desc: 'The checks could not run.', pass: false, observed: String(e) }; }
      const runtime = problemsSeen();

      // Problems, split into new and already present.
      const problems = []; const old = isNew ? { errors: [], failed: [] } : b;
      const note = (kind, text, existed) => { problems.push({ kind, text, isNew: !existed }); if (!existed && !counted.has(page + kind + text)) { counted.add(page + kind + text); newProblems++; } };
      for (const e of new Set([...a.errors, ...runtime.errors])) note('Console error', e, old.errors.includes(e));
      for (const f of new Set([...a.failed, ...runtime.failed])) note('Failed request', f, old.failed.includes(f));
      if (a.measured.scrollW > a.measured.vw + 1) note('Horizontal overflow', `Page is ${a.measured.scrollW}px wide in a ${a.measured.vw}px window. Widest: ${a.measured.offenders.join(', ') || 'unknown'}`, !isNew && b.measured.scrollW > b.measured.vw + 1);
      for (const [, c] of flat(behaviour)) if (c.pass === false) note('Behaviour', `${c.label}: ${c.observed}`, false);
      const oldContrast = new Set((isNew ? [] : b.measured.contrast.failing).map(f => f.el + f.fg + f.bg));
      const contrast = a.measured.contrast.failing.map(f => ({ ...f, isNew: !oldContrast.has(f.el + f.fg + f.bg) }));
      for (const f of contrast) if (!f.overImage) note('Contrast', `"${f.text}" is ${f.ratio}:1, needs ${f.need}:1 (${f.fg} on ${f.bg})`, !f.isNew);

      entry.viewports.push({ w, height: { before: isNew ? null : b.measured.height, after: a.measured.height }, sections, unchanged, styleChanges: styleChanges.slice(0, 80), styleChangeCount: styleChanges.length, added, removed, behaviour, contrast: { textNodes: a.measured.contrast.textNodes, failing: contrast }, problems });
    }
    result.push(entry);
  }

  const data = { mode: 'review', project: cfg.name, generated: new Date().toISOString(), seconds: 0, base: baseDesc, baseDesc, changedFiles, sharedChanged: shared, widths: cfg.widths, pages: result, newProblems, imagesSkipped: result.some(e => e.viewports.some(v => (v.sections || []).some(s => s.before?.skipped || s.after?.skipped))) };
  const sheets = await contactSheets(out, result);
  data.seconds = +((Date.now() - started) / 1000).toFixed(1);
  fs.writeFileSync(path.join(out, 'data.json'), JSON.stringify(data));
  render('review'); stamp('review');

  // Terse summary: one line per page that needs attention, then where to look.
  for (const e of result) {
    const v = e.viewports.filter(x => !x.missing); const miss = e.viewports.find(x => x.missing);
    if (miss) { console.log(`  ${e.path}  DID NOT LOAD (${miss.status})`); newProblems++; continue; }
    const changed = [...new Set(v.flatMap(x => x.sections.filter(s => s.state !== 'unstable').map(s => s.key)))], bad = v.flatMap(x => x.problems.filter(p => p.isNew));
    const unstable = [...new Set(v.flatMap(x => x.sections.filter(s => s.state === 'unstable').map(s => s.key)))];
    if (changed.length || bad.length || e.isNew || unstable.length) console.log(`  ${e.path}  ${e.isNew ? 'no earlier version; ' : ''}${changed.length ? 'differs: ' + changed.join(', ') : 'looks the same'}${unstable.length ? '  (ignored, differs on every load: ' + unstable.join(', ') + ')' : ''}${(sheets[e.path] || []).length ? '  sheets: ' + sheets[e.path].join(' ') : ''}`);
    for (const p of [...new Map(bad.map(p => [p.kind + p.text, p])).values()]) console.log(`    NEW ${p.kind}: ${p.text}`);
  }
  const quiet = result.filter(e => !e.isNew && e.viewports.every(v => !v.missing && !v.sections.length && !v.problems.some(p => p.isNew))).length;
  if (quiet) console.log(`  ${quiet} page${quiet > 1 ? 's' : ''} look the same and have no new problems.`);
  console.log(`${newProblems ? newProblems + ' new problem' + (newProblems > 1 ? 's' : '') : 'No new problems'}. ${Math.round(data.seconds)}s. Sheets and report in ${relOut(out)}/${!useGit && !useUrl ? '. Run "snapshot" to accept this as the new baseline.' : ''}`);
  return newProblems ? 1 : 0;
}

// One or more images per page with every changed section side by side at reduced size, so the
// whole change can be looked at in a few reads instead of one per capture.
async function contactSheets(out, pages) {
  const host = await serve(out); cleanups.push(host.close);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const listed = {};
  await viewport(1240); await motion('reduce');
  for (const e of pages) {
    const rows = e.viewports.filter(v => !v.missing).flatMap(v => v.sections.filter(s => s.state !== 'unstable' && (s.before?.img || s.after?.img)).map(s => ({ v, s })));
    if (!rows.length) continue;
    // Desktop pairs take a full row; narrow (mobile) pairs sit two to a row.
    const cw = w => (w < 500 ? 292 : 600);
    const cell = (x, w) => (x?.img ? `<img src="${esc(x.img)}" style="width:${cw(w)}px">` : `<div class="none" style="width:${cw(w)}px">${x ? 'not captured' : 'none'}</div>`);
    const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:10px;background:#fff;font:13px/1.3 system-ui,sans-serif;color:#111;width:1220px;display:flex;flex-wrap:wrap;gap:0 20px;align-items:flex-start}.row{padding:8px 0;border-bottom:2px solid #999;width:1216px}.row.m{width:598px}.t{font-weight:600;margin-bottom:6px}.p{display:flex;gap:10px;align-items:flex-start}.p>*{border:1px solid #bbb}img{display:block;height:auto}.none{padding:20px 0;text-align:center;color:#777;background:#eee}small{font-weight:400;color:#555}</style>` +
      rows.map(({ v, s }) => `<div class="row${v.w < 500 ? ' m' : ''}"><div class="t">${v.w}px · #${esc(s.key)} ${esc(s.label)} <small>${s.state}${s.pct !== null && s.pct !== undefined ? ', ' + s.pct + '% differ' : ''} · before | after</small></div><div class="p">${cell(s.before, v.w)}${cell(s.after, v.w)}</div></div>`).join('');
    fs.writeFileSync(path.join(out, '_sheet.html'), html);
    await load(host.url + '/_sheet.html');
    const rects = JSON.parse(await evalJS(`JSON.stringify([...document.querySelectorAll('.row')].map(r=>{const b=r.getBoundingClientRect();return[Math.round(b.top+scrollY),Math.round(b.height)]}))`));
    const lines = new Map(); for (const [y, h] of rects) lines.set(y, Math.max(lines.get(y) || 0, h));
    const groups = []; let cur = null;
    for (const [y, h] of [...lines].sort((a, b) => a[0] - b[0])) { if (!cur || y + h - cur.y > 1900) { cur = { y, h }; groups.push(cur); } else cur.h = y + h - cur.y; }
    listed[e.path] = [];
    for (const [i, g] of groups.entries()) { const name = `sheets/${slug(e.path)}-${i + 1}.jpg`; fs.writeFileSync(path.join(out, name), await capture(g.y, 1240, g.h, 1, 'jpeg')); listed[e.path].push(name); }
  }
  fs.rmSync(path.join(out, '_sheet.html'), { force: true });
  return listed;
}

// ---------------------------------------------------------------- audit
async function audit() {
  let page = positional[0]; if (!page) die('usage: node check.mjs audit <page>, for example: audit about.html');
  page = toPagePath(page.replace(/^https?:\/\/[^/]+/, ''));
  const out = path.join(cfg.out, 'audit');
  fs.rmSync(path.join(out, 'img'), { recursive: true, force: true }); fs.mkdirSync(path.join(out, 'img'), { recursive: true });
  const save = (name, buf) => { fs.writeFileSync(path.join(out, 'img', name), buf); return 'img/' + name; };
  const started = Date.now();
  let origin = cfg.target.url; if (!REMOTE) { const s = await serve(cfg.target.dir); cleanups.push(s.close); origin = s.url; }
  await startBrowser();
  const auditProbe = read('audit-probe.js');
  const merged = new Map(); const viewports = []; let facts = {}; let crops = 0;
  for (const w of [1280, 768, 375]) {
    await viewport(w); await motion('reduce');
    const status = await load(origin + page);
    if (status >= 400 && !/404/.test(page)) { console.error(`${page} returned ${status}.`); await finish(2); }
    const seen = problemsSeen();
    const sections = [];
    for (const b of await blockList()) sections.push({ id: b.key, label: b.label, h: b.h, img: save(`${w}-${b.key}.jpg`, await capture(b.y, w, b.h, scaleFor(w), 'jpeg')) });
    const result = await evalJS(`(${auditProbe})()`) || { issues: [], facts: {} };
    const size = JSON.parse(await evalJS('JSON.stringify([document.documentElement.scrollHeight,document.documentElement.scrollWidth,window.__w||innerWidth])'));
    if (w === 1280) facts = { ...result.facts, requests: seen.requests };
    const found = [...result.issues,
      ...seen.errors.map(e => ({ rule: 'console-error', severity: 'high', category: 'Scripts', title: 'Console error on load', detail: e, fix: 'Open the page with DevTools and fix the script error.', count: 1, where: [], rect: null })),
      ...seen.failed.map(f => ({ rule: 'failed-request', severity: 'high', category: 'Links', title: 'A file the page asks for does not load', detail: f, fix: 'Correct the path or add the missing file.', count: 1, where: [f], rect: null }))];
    for (const i of found) {
      const key = i.rule + '|' + i.title + (i.rule === 'console-error' || i.rule === 'failed-request' ? '|' + i.detail : '');
      const m = merged.get(key);
      if (m) { m.viewports.push(w); m.count = Math.max(m.count, i.count); m.where = [...new Set([...m.where, ...(i.where || [])])].slice(0, 5); }
      else { const { rect, ...keep } = i; merged.set(key, { ...keep, where: (i.where || []).slice(0, 5), viewports: [w], img: null, source: 'script' }); }
      const item = merged.get(key);
      if (!item.img && i.rect && i.rect.h > 0 && crops < 30) item.img = save(`issue-${crops++}-${i.rule}.jpg`, await capture(Math.max(0, Math.round(i.rect.y) - 28), w, Math.min(Math.round(i.rect.h) + 56, 520), scaleFor(w), 'jpeg'));
    }
    facts.errors = [...new Set([...(facts.errors || []), ...seen.errors])]; facts.failed = [...new Set([...(facts.failed || []), ...seen.failed])];
    viewports.push({ w, height: size[0], overflow: size[1] > size[2] + 1, sections });
  }
  const rank = { high: 0, medium: 1, low: 2 };
  const issues = [...merged.values()].map(i => ({ ...i, viewports: i.viewports.sort((a, b) => a - b) })).sort((a, b) => rank[a.severity] - rank[b.severity] || a.category.localeCompare(b.category));
  const data = { mode: 'audit', project: cfg.name, generated: new Date().toISOString(), seconds: +((Date.now() - started) / 1000).toFixed(1), page, title: facts.title || '', facts, viewports: viewports.sort((a, b) => a.w - b.w), issues };
  fs.writeFileSync(path.join(out, 'data.json'), JSON.stringify(data)); render('audit');
  const n = s => issues.filter(i => i.severity === s).length;
  for (const i of issues) console.log(`  ${i.severity.toUpperCase().padEnd(6)} ${i.title}${i.count > 1 ? ` (${i.count})` : ''}${i.viewports.length < 3 ? ' @' + i.viewports.join(',') : ''}${i.where[0] ? '  e.g. ' + i.where[0] : ''}`);
  console.log(`${page}: ${n('high')} high, ${n('medium')} medium, ${n('low')} low. ${Math.round(data.seconds)}s. Captures and report in ${relOut(out)}/`);
  return n('high') ? 1 : 0;
}

let code = 2;
try { code = mode === 'review' ? await review() : mode === 'snapshot' ? await snapshot() : await audit(); } catch (e) { console.error(e); }
await finish(code);
