async () => {
  // Measurements taken on both versions of a page so they can be compared: overflow, text contrast,
  // and the computed styles of headings, buttons, sections and form fields.
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const de = document.documentElement;
  const out = { title: document.title, vw: (window.__w || innerWidth), scrollW: de.scrollWidth, height: de.scrollHeight };
  const label = el => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '');

  // Elements that stick out past the right edge and are not inside a clipped or scrolling box.
  const clipped = el => { for (let a = el.parentElement; a && a !== document.body && a !== de; a = a.parentElement) if (getComputedStyle(a).overflowX !== 'visible') return true; return false; };
  out.offenders = out.scrollW > (window.__w || innerWidth) + 1 ? [...document.body.querySelectorAll('*')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > (window.__w || innerWidth) + 1 && !clipped(e); }).slice(0, 5).map(label) : [];

  // Contrast of every visible piece of text against its nearest background.
  const rgb = v => { const m = v.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined || isNaN(p[3]) ? 1 : p[3] }; };
  const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
  const lum = c => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(c.r) + .7152 * f(c.g) + .0722 * f(c.b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  // A gradient counts through its colour stops; the stop with the worst contrast is reported and flagged for a look by eye.
  const stopsOf = v => [...v.matchAll(/rgba?\([^)]+\)/g)].map(m => rgb(m[0])).filter(c => c && c.a >= .5);
  const bgOf = (el, fg0) => { const layers = []; let image = false, stops = null; for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e); if (c.backgroundImage.includes('gradient')) { const s = stopsOf(c.backgroundImage); if (s.length) { stops = s; image = true; break; } } else if (c.backgroundImage !== 'none') image = true; const b = rgb(c.backgroundColor); if (b && b.a > 0) { layers.push(b); if (b.a === 1) break; } }
    const flatten = start => { let base = start; for (const l of [...layers].reverse()) base = over(l, base); return base; };
    const bases = (stops || [{ r: 255, g: 255, b: 255, a: 1 }]).map(s => flatten({ ...s, a: 1 }));
    return { base: bases.sort((a, b) => ratio(over(fg0, a), a) - ratio(over(fg0, b), b))[0], image }; };
  const hex = c => '#' + [c.r, c.g, c.b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  const freeze = document.createElement('style'); freeze.textContent = '*,*::before,*::after{transition:none!important}'; document.head.append(freeze); await sleep(60);
  const seen = new Map(); let textNodes = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode());) {
    if (!n.textContent.trim()) continue; const el = n.parentElement; if (!el || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue;
    if (el.closest('[hidden],[inert],[aria-hidden=true]')) continue;
    const c = getComputedStyle(el); const r = el.getBoundingClientRect(); if (!r.width || !r.height || c.visibility === 'hidden' || c.display === 'none') continue;
    const fg0 = rgb(c.color); if (!fg0) continue; textNodes++;
    const { base, image } = bgOf(el, fg0); const fg = over(fg0, base); const cr = ratio(fg, base);
    const size = parseFloat(c.fontSize), need = size >= 24 || (size >= 18.66 && Number(c.fontWeight) >= 700) ? 3 : 4.5;
    if (cr >= 1.05 && cr < need) { const key = hex(fg) + hex(base) + label(el); if (!seen.has(key)) seen.set(key, { el: label(el), text: n.textContent.trim().slice(0, 40), fg: hex(fg), bg: hex(base), ratio: +cr.toFixed(2), need, overImage: image }); }
  }
  freeze.remove();
  out.contrast = { textNodes, failing: [...seen.values()].sort((a, b) => a.ratio - b.ratio).slice(0, 20) };

  // Landmark elements, keyed by the block they sit in, so the same element can be matched across versions.
  const blocks = window.__blocks ? window.__blocks() : [];
  const props = ['color', 'backgroundColor', 'backgroundImage', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textTransform', 'textAlign', 'borderRadius', 'boxShadow', 'padding', 'display'];
  const counts = {}, landmarks = {}; let n = 0;
  for (const e of document.querySelectorAll('h1,h2,h3,.button,button,header,footer,main section,body > section,input,textarea,select')) {
    const r = e.getBoundingClientRect(); if (!r.width || !r.height || e.closest('[hidden]')) continue; if (++n > 260) break;
    const block = blocks.find(b => b.el.contains(e)); const base = (block ? block.key : 'page') + ' › ' + label(e);
    counts[base] = (counts[base] || 0) + 1; const key = counts[base] > 1 ? `${base} (${counts[base]})` : base;
    const c = getComputedStyle(e); const entry = Object.fromEntries(props.map(p => [p, c[p].length > 110 ? c[p].slice(0, 110) + '…' : c[p]]));
    if (/^(H[1-3]|BUTTON|A)$/.test(e.tagName)) entry.text = (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 70);
    landmarks[key] = entry;
  }
  out.landmarks = landmarks;
  return out;
}
