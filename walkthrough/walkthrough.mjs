#!/usr/bin/env node
// walkthrough: record a captioned video of a route through a site, from a list of steps.
// Headless Chrome over the DevTools Protocol. No dependencies, no ffmpeg (Node 22+, Chrome or Edge).
//
//   node walkthrough.mjs steps.json [--out <dir>]
//
// Writes into the out folder: walkthrough.mp4 (or .webm), captions.vtt, steps/NN.jpg, index.html (video plus written steps).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const stepsFile = args.find(a => !a.startsWith('--'));
if (!stepsFile) { console.error('usage: node walkthrough.mjs steps.json [--out <dir>]'); process.exit(2); }
const plan = JSON.parse(fs.readFileSync(stepsFile, 'utf8'));
const planDir = path.dirname(path.resolve(stepsFile));
const outDir = path.resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : path.join(planDir, 'walkthrough-out'));
const W = plan.viewport?.width || 1280, H = plan.viewport?.height || 720, FPS = 20, BAR = 104;
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.rmSync(outDir, { recursive: true, force: true }); fs.mkdirSync(path.join(outDir, 'steps'), { recursive: true });

// ---------------------------------------------------------------- local servers
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml' };
const listen = handler => new Promise(resolve => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${s.address().port}`, close: () => s.close() })); });
function staticSite(root) {
  return listen((req, res) => {
    let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { p = '/'; }
    let file = path.join(root, p);
    if (!file.startsWith(root) || p.split('/').some(s => s.startsWith('.'))) file = null;
    if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) { if (!p.endsWith('/')) { res.writeHead(301, { Location: p + '/' }); return res.end(); } file = path.join(file, 'index.html'); }
    if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
}
const cleanups = [];
const finish = async code => { for (const c of cleanups.reverse()) try { c(); } catch { } await sleep(300); process.exit(code); };
let base = plan.base?.url?.replace(/\/$/, '');
if (!base) { const s = await staticSite(path.resolve(planDir, plan.base?.dir || '.')); cleanups.push(s.close); base = s.url; }

// ---------------------------------------------------------------- browser
const chromePath = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && fs.existsSync(p));
if (!chromePath) { console.error('Chrome or Edge not found. Set CHROME_PATH.'); process.exit(2); }
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'walkthrough-'));
const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--window-size=${W},${H + BAR}`, 'about:blank'], { stdio: 'ignore' });
cleanups.push(() => { try { chrome.kill(); } catch { } setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { } }, 200); });
let port; for (let i = 0; i < 60 && !port; i++) { await sleep(200); try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim(); } catch { } }
if (!port) { console.error('Chrome did not start.'); await finish(2); }
const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let closing = false; cleanups.push(() => { closing = true; ws.close(); });
let seq = 0; const pending = new Map(); const listeners = new Set();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) pending.get(m.id)?.(m.result ?? m.error); else for (const l of listeners) l(m); };
ws.onclose = () => { if (!closing) { console.error('Browser connection closed.'); process.exit(2); } };
const cdp = (method, params = {}) => new Promise(res => { pending.set(++seq, res); ws.send(JSON.stringify({ id: seq, method, params })); });
const evalJS = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value;
await cdp('Page.enable'); await cdp('Runtime.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await cdp('Emulation.setScrollbarsHidden', { hidden: true });
if (plan.init) await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `try{${plan.init}}catch(e){}` });

// ---------------------------------------------------------------- recording
const now = () => Date.now() / 1000;
const frames = []; // { t, file }
const framesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walkthrough-frames-')); cleanups.push(() => fs.rmSync(framesDir, { recursive: true, force: true }));
let navigated = 0, loaded = 0;
listeners.add(m => {
  if (m.method === 'Page.screencastFrame') { const file = `${frames.length}.jpg`; fs.writeFileSync(path.join(framesDir, file), Buffer.from(m.params.data, 'base64')); frames.push({ t: m.params.metadata.timestamp || now(), file }); cdp('Page.screencastFrameAck', { sessionId: m.params.sessionId }); }
  if (m.method === 'Page.frameNavigated' && !m.params.frame.parentId) navigated++;
  if (m.method === 'Page.loadEventFired') loaded++;
});
const waitLoad = async (was, ms = 15000) => { for (let i = 0; i < ms / 100 && loaded === was; i++) await sleep(100); await sleep(500); };
const timeline = { captions: [], cursor: [], clicks: [], rings: [] };
let cx = W / 2, cy = H / 2;
const mouse = (type, x, y, extra = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'none', ...extra });
async function moveTo(x, y, ms = 650) {
  const x0 = cx, y0 = cy, n = Math.max(8, Math.round(ms / 25));
  for (let i = 1; i <= n; i++) { const k = i / n, e = 1 - Math.pow(1 - k, 3); cx = x0 + (x - x0) * e; cy = y0 + (y - y0) * e; await mouse('mouseMoved', cx, cy); timeline.cursor.push({ t: now(), x: cx, y: cy }); await sleep(ms / n); }
}
// Find an element by CSS selector, or by visible text with { "text": "..." }, and scroll it into view.
const FIND = `(t)=>{const vis=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden'};
  if(typeof t==='string')return [...document.querySelectorAll(t)].find(vis)||null;
  const want=t.text.toLowerCase();const txt=e=>(e.innerText||e.value||e.getAttribute('aria-label')||e.getAttribute('placeholder')||'').trim().toLowerCase();
  // Controls first, so a link inside a heading wins over the heading around it.
  for(const sel of t.within?[t.within]:['a,button,[role=button],[role=tab],summary,input,select,textarea','label,h1,h2,h3,h4,th,caption,legend']){
    const all=[...document.querySelectorAll(sel)].filter(vis);const hit=all.find(e=>txt(e)===want)||all.find(e=>txt(e).includes(want));if(hit)return hit}
  return null}`;
async function locate(t, scroll = true) {
  for (let i = 0; i < 40; i++) {
    const r = await evalJS(`(async()=>{const e=(${FIND})(${JSON.stringify(t)});if(!e)return null;
      const inView=()=>{const r=e.getBoundingClientRect();return r.top>=70&&r.bottom<=innerHeight-40};
      if(${scroll}&&!inView()){e.scrollIntoView({behavior:'smooth',block:'center'});let last=-1,same=0;for(let i=0;i<60&&same<4;i++){await new Promise(r=>setTimeout(r,60));same=scrollY===last?same+1:0;last=scrollY}}
      const r=e.getBoundingClientRect();return JSON.stringify({x:r.left,y:r.top,w:r.width,h:r.height})})()`);
    if (r) return JSON.parse(r);
    await sleep(200);
  }
  return null;
}
const label = t => (typeof t === 'string' ? t : `"${t.text}"`);

console.log(`Recording "${plan.name || 'walkthrough'}" at ${W}x${H} from ${plan.base?.url || 'local files'}`);
let was = loaded; await cdp('Page.navigate', { url: base + (plan.start || '/') }); await waitLoad(was);
await cdp('Page.startScreencast', { format: 'jpeg', quality: 82, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
await mouse('mouseMoved', cx, cy); await sleep(400);
const stills = []; let failed = null;
for (const [i, step] of plan.steps.entries()) {
  const t0 = now(); const caption = { t0, t1: t0, text: step.say || '', n: i + 1 }; timeline.captions.push(caption);
  const hold = Math.max(2200, (step.say || '').split(/\s+/).length * 380);
  if (step.say) await sleep(700); // let the caption land before anything moves
  const tgt = step.click ?? step.type ?? step.hover ?? step.scroll ?? step.show;
  if (tgt !== undefined) {
    const r = await locate(tgt);
    if (!r) { failed = `Step ${i + 1}: could not find ${label(tgt)} on ${await evalJS('location.pathname')}`; console.error(failed); break; }
    if (step.scroll === undefined) {
      await moveTo(r.x + r.w / 2, r.y + r.h / 2);
      timeline.rings.push({ t0: now(), t1: now() + 1.1, x: r.x, y: r.y, w: r.w, h: r.h });
      await sleep(350);
    } else timeline.rings.push({ t0: now(), t1: now() + 1.4, x: r.x, y: r.y, w: r.w, h: r.h });
    if (step.click !== undefined || step.type !== undefined) {
      const navWas = navigated, loadWas = loaded;
      await mouse('mousePressed', cx, cy, { button: 'left', clickCount: 1 }); timeline.clicks.push({ t: now(), x: cx, y: cy }); await sleep(60); await mouse('mouseReleased', cx, cy, { button: 'left', clickCount: 1 });
      if (step.type !== undefined) {
        await sleep(200); await evalJS(`document.activeElement&&document.activeElement.select&&document.activeElement.select();true`);
        for (const ch of String(step.text ?? '')) { await cdp('Input.insertText', { text: ch }); await sleep(70); }
        if (step.enter) { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); }
      }
      await sleep(900);
      if (navigated !== navWas) await waitLoad(loadWas);
    }
  }
  await sleep(step.wait ?? 600);
  const spent = (now() - t0) * 1000; if (spent < hold) await sleep(hold - spent);
  caption.t1 = now();
  const shot = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 80 }); const file = `steps/${String(i + 1).padStart(2, '0')}.jpg`;
  fs.writeFileSync(path.join(outDir, file), Buffer.from(shot.data, 'base64')); stills.push({ n: i + 1, say: step.say || '', img: file, page: await evalJS('location.pathname') });
}
await sleep(600); await cdp('Page.stopScreencast');
if (!frames.length) { console.error('No frames were captured.'); await finish(2); }

// ---------------------------------------------------------------- encode in the browser (canvas + MediaRecorder)
const T0 = frames[0].t, rel = t => +(t - T0).toFixed(3);
const end = rel(timeline.captions.at(-1)?.t1 || frames.at(-1).t) + 0.6;
const meta = { W, H, BAR, FPS, end, total: plan.steps.length,
  frames: frames.map(f => ({ t: rel(f.t), file: f.file })),
  captions: timeline.captions.filter(c => c.text).map(c => ({ t0: Math.max(0, rel(c.t0)), t1: rel(c.t1), text: c.text, n: c.n })),
  cursor: timeline.cursor.map(c => ({ t: rel(c.t), x: Math.round(c.x), y: Math.round(c.y) })),
  clicks: timeline.clicks.map(c => ({ t: rel(c.t), x: Math.round(c.x), y: Math.round(c.y) })),
  rings: timeline.rings.map(r => ({ t0: rel(r.t0), t1: rel(r.t1), x: r.x, y: r.y, w: r.w, h: r.h })) };
let done; const result = new Promise(r => done = r);
const enc = await listen((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/encoder.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(HERE, 'encoder.html'))); }
  if (u.pathname === '/meta.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(meta)); }
  if (u.pathname.startsWith('/f/')) { const f = path.join(framesDir, path.basename(u.pathname)); if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return fs.createReadStream(f).pipe(res); }
  if (u.pathname === '/out' && req.method === 'POST') { const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => { res.writeHead(200); res.end('ok'); done({ ext: u.searchParams.get('ext') || 'webm', data: Buffer.concat(chunks) }); }); return; }
  if (u.pathname === '/fail' && req.method === 'POST') { const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => { res.writeHead(200); res.end('ok'); done({ error: Buffer.concat(chunks).toString() }); }); return; }
  res.writeHead(404); res.end();
});
cleanups.push(enc.close);
console.log(`Captured ${frames.length} frames over ${end.toFixed(1)}s. Encoding the video (takes about as long as the video runs)...`);
await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H + BAR, deviceScaleFactor: 1, mobile: false });
await cdp('Page.navigate', { url: enc.url + '/encoder.html' });
const video = await Promise.race([result, sleep((end + 60) * 1000).then(() => ({ error: 'encoding timed out' }))]);

// ---------------------------------------------------------------- outputs
const stamp = s => { const ms = Math.round(s * 1000); const p = (n, l = 2) => String(n).padStart(l, '0'); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}.${p(ms % 1000, 3)}`; };
fs.writeFileSync(path.join(outDir, 'captions.vtt'), 'WEBVTT\n\n' + meta.captions.map((c, i) => `${i + 1}\n${stamp(c.t0)} --> ${stamp(c.t1)}\n${c.text}\n`).join('\n'));
let videoFile = null;
if (video.data) { videoFile = `walkthrough.${video.ext}`; fs.writeFileSync(path.join(outDir, videoFile), video.data); } else console.error('Video was not produced: ' + video.error);
const data = { name: plan.name || 'Walkthrough', site: plan.base?.url || plan.siteName || '', seconds: +end.toFixed(1), video: videoFile, steps: stills.map(s => ({ ...s, t: meta.captions.find(c => c.n === s.n)?.t0 ?? 0 })), failed, generated: new Date().toISOString() };
fs.writeFileSync(path.join(outDir, 'index.html'), fs.readFileSync(path.join(HERE, 'player.html'), 'utf8').replace(/<title>[^<]*<\/title>/, `<title>${String(data.name).replace(/[&<>]/g, '')}</title>`).replace('/*DATA*/null', () => JSON.stringify(data).replace(/</g, '\\u003c')));
console.log(`${failed ? 'STOPPED EARLY. ' : ''}${stills.length} of ${plan.steps.length} steps recorded.${videoFile ? ` Video: ${videoFile} (${(video.data.length / 1e6).toFixed(1)} MB, ${end.toFixed(0)}s).` : ''} Output in ${path.relative(process.cwd(), outDir).replace(/\\/g, '/') || '.'}/`);
await finish(failed || !videoFile ? 1 : 0);
