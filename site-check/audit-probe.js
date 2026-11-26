async () => {
  const issues = [];
  const $$ = s => [...document.querySelectorAll(s)];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const iw = (window.__w || innerWidth);
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const sel = el => { const c = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : ''; return el.tagName.toLowerCase() + (c ? '.' + c : ''); };
  const label = el => {
    const t = clean(el.innerText ?? el.textContent) || clean(el.getAttribute('aria-label')) || clean(el.getAttribute('alt')) || (el.getAttribute('src') || '').split('/').pop().split('?')[0] || (el.id ? '#' + el.id : '');
    return sel(el) + (t ? ' "' + t.slice(0, 40) + '"' : '');
  };
  const isVisible = el => { const r = el.getBoundingClientRect(); if (!r.width && !r.height) return false; const c = getComputedStyle(el); return c.visibility !== 'hidden' && c.display !== 'none'; };
  const rectOf = el => { if (!el) return null; const r = el.getBoundingClientRect(); return r.width || r.height ? { y: Math.round(r.top + scrollY), h: Math.round(r.height) } : null; };
  const add = i => issues.push({ where: [], count: 1, rect: null, ...i });
  // base: rule, severity, category, title, detail, fix. fn(el) may return a suffix for each Where line.
  const flag = (base, els, fn) => add({ ...base, count: base.count ?? els.length, where: els.slice(0, 5).map(e => label(e) + (fn ? fn(e) : '')), rect: rectOf(els.find(isVisible) || els[0]) });
  const check = async f => { try { await f(); } catch (e) { /* one failing check must not lose the rest */ } };
  const clippedBy = el => { for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o !== 'visible') return true; } return false; };
  const ownText = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
  const ownTextLen = el => [...el.childNodes].filter(n => n.nodeType === 3).reduce((a, n) => a + n.textContent.trim().length, 0);
  const sameOrigin = a => { try { const u = new URL(a.href); return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === location.origin; } catch { return false; } };

  // ---------- Layout
  await check(async () => {
    const sw = document.documentElement.scrollWidth;
    if (sw <= iw + 1) return;
    const over = $$('body *').filter(e => {
      const r = e.getBoundingClientRect(); if (!r.width || !r.height) return false;
      if (r.right <= iw + 1 && r.left >= -1) return false;
      const c = getComputedStyle(e); if (c.position === 'fixed' || c.visibility === 'hidden' || c.display === 'none') return false;
      return !clippedBy(e);
    });
    const set = new Set(over);
    const top = over.filter(e => !set.has(e.parentElement));
    flag({ rule: 'layout-overflow-x', severity: 'high', category: 'Layout', title: 'Page scrolls sideways', detail: `The page is ${sw}px wide in a ${iw}px viewport, so visitors can scroll horizontally.`, fix: 'Constrain the widest element listed below with max-width:100% or let it wrap.' }, top.length ? top : [document.body], e => { const r = e.getBoundingClientRect(); return ` (${Math.round(r.left)} to ${Math.round(r.right)}px)`; });
    issues[issues.length - 1].count = top.length || 1;
  });

  await check(async () => {
    const hits = $$('body *').filter(e => {
      // A box 4px or smaller is the screen-reader-only pattern, hidden on purpose.
      if (!ownText(e) || e.clientWidth <= 4 || e.clientHeight <= 4 || e.scrollWidth <= e.clientWidth + 1) return false;
      const c = getComputedStyle(e);
      if (!['hidden', 'clip'].includes(c.overflowX) || c.textOverflow === 'ellipsis' || c.display === 'inline') return false;
      return isVisible(e);
    });
    if (hits.length) flag({ rule: 'text-clipped', severity: 'medium', category: 'Layout', title: 'Text is cut off by its own box', detail: 'The text is wider than the box that holds it and the box hides the overflow, so part of the text cannot be read.', fix: 'Allow the text to wrap or widen the box.' }, hits, e => ` (${e.scrollWidth}px of text in ${e.clientWidth}px)`);
  });

  await check(async () => {
    if (iw >= 500) return;
    const hits = $$('p,h1,h2,h3,h4,h5,h6,li,blockquote,figcaption,dd,dt,td,label').filter(e => {
      if (ownTextLen(e) < 15 || !isVisible(e)) return false;
      const c = getComputedStyle(e); if (c.display === 'inline' || c.position === 'fixed') return false;
      // Anything reaching past the screen is an off-screen carousel slide or an overflow problem, reported elsewhere.
      const r = e.getBoundingClientRect(); if (r.width > iw + 1 || r.right > iw + 1 || r.left < -1) return false;
      const left = r.left + parseFloat(c.paddingLeft) + parseFloat(c.borderLeftWidth), right = r.right - parseFloat(c.paddingRight) - parseFloat(c.borderRightWidth);
      return left < 8 || right > iw - 8;
    });
    if (hits.length) flag({ rule: 'edge-gutter', severity: 'low', category: 'Layout', title: 'Text sits close to the screen edge', detail: `Text blocks start or end less than 8px from the edge of a ${iw}px screen, which feels cramped and is easy to clip on rounded screens.`, fix: 'Add at least 16px of side padding to the container.' }, hits, e => { const r = e.getBoundingClientRect(); return ` (${Math.round(r.left)} to ${Math.round(r.right)}px)`; });
  });

  await check(async () => {
    if (iw >= 500) return;
    const hits = $$('a[href],button,input:not([type=hidden]),select,textarea,[role=button],summary').filter(e => {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || (r.width <= 1 && r.height <= 1) || r.right < 0 || r.left > iw) return false;
      if (Math.min(r.width, r.height) >= 24 && r.width >= 24 && r.height >= 24) return false;
      if (!isVisible(e) || e.disabled) return false;
      if (e.tagName === 'A' && e.parentElement && [...e.parentElement.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return false;
      return true;
    });
    if (!hits.length) return;
    const tiny = hits.some(e => { const r = e.getBoundingClientRect(); return Math.min(r.width, r.height) < 16; });
    flag({ rule: 'tap-target-small', severity: tiny ? 'medium' : 'low', category: 'Layout', title: 'Tap targets are smaller than 24px', detail: 'Buttons, links or fields measure under 24px in at least one direction, which makes them hard to hit on a phone.', fix: 'Give each one a minimum size of 24px (44px is better) with padding.' }, hits, e => { const r = e.getBoundingClientRect(); return ` (${Math.round(r.width)}x${Math.round(r.height)}px)`; });
  });

  // ---------- Contrast
  await check(async () => {
    const rgb = v => { const m = v.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined || isNaN(p[3]) ? 1 : p[3] }; };
    const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
    const lum = c => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(c.r) + .7152 * f(c.g) + .0722 * f(c.b); };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
    const stopsOf = v => [...v.matchAll(/rgba?\([^)]+\)/g)].map(m => rgb(m[0])).filter(c => c && c.a >= .5);
    const bgOf = (el, fg0) => { const layers = []; let image = false, stops = null; for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e); if (c.backgroundImage.includes('gradient')) { const s = stopsOf(c.backgroundImage); if (s.length) { stops = s; image = true; break; } } else if (c.backgroundImage !== 'none') image = true; const b = rgb(c.backgroundColor); if (b && b.a > 0) { layers.push(b); if (b.a === 1) break; } }
      const flat = start => { let base = start; for (const l of [...layers].reverse()) base = over(l, base); return base; };
      const bases = (stops || [{ r: 255, g: 255, b: 255, a: 1 }]).map(s => flat({ ...s, a: 1 }));
      const base = bases.sort((a, b) => ratio(over(fg0, a), a) - ratio(over(fg0, b), b))[0]; return { base, image }; };
    const hex = c => '#' + [c.r, c.g, c.b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
    const freeze = document.createElement('style'); freeze.textContent = '*,*::before,*::after{transition:none!important}'; document.head.append(freeze);
    const seen = new Map();
    try {
      await sleep(60);
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n; (n = walker.nextNode());) {
        if (!n.textContent.trim()) continue; const el = n.parentElement; if (!el || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue;
        if (el.closest('[hidden],[inert],[aria-hidden=true]')) continue;
        const c = getComputedStyle(el); const r = el.getBoundingClientRect(); if (!r.width || !r.height || c.visibility === 'hidden' || c.display === 'none') continue;
        const fg0 = rgb(c.color); if (!fg0) continue;
        const { base, image } = bgOf(el, fg0); const fg = over(fg0, base); const cr = ratio(fg, base);
        const size = parseFloat(c.fontSize), large = size >= 24 || (size >= 18.66 && Number(c.fontWeight) >= 700); const need = large ? 3 : 4.5;
        if (cr >= 1.05 && cr < need) { const key = hex(fg) + hex(base) + sel(el); if (!seen.has(key)) seen.set(key, { el, ratio: +cr.toFixed(2), need, image, count: 0 }); seen.get(key).count++; }
      }
    } finally { freeze.remove(); }
    const all = [...seen.values()].sort((a, b) => a.ratio - b.ratio);
    const note = f => ` (${f.ratio}:1, needs ${f.need}:1)`;
    const hard = all.filter(f => !f.image), soft = all.filter(f => f.image);
    const mk = (list, base) => { const total = list.reduce((a, f) => a + f.count, 0); add({ ...base, count: total, where: list.slice(0, 5).map(f => label(f.el) + note(f)), rect: rectOf(list.map(f => f.el).find(isVisible) || list[0].el) }); };
    if (hard.length) mk(hard, { rule: 'contrast-fail', severity: hard[0].ratio < 3 ? 'high' : 'medium', category: 'Accessibility', title: 'Text does not have enough contrast', detail: 'The text colour is too close to the background colour behind it. WCAG AA asks for 4.5:1, or 3:1 for large text.', fix: 'Darken the text or lighten the background until the ratio passes.' });
    if (soft.length) mk(soft, { rule: 'contrast-gradient', severity: 'low', category: 'Accessibility', title: 'Text over a gradient or image needs a look by eye', detail: 'The text was measured against the weakest colour stop of the gradient behind it and came in below the AA ratio. The real result depends on where the text sits.', fix: 'Check the text by eye and darken the gradient behind it if it is hard to read.' });
  });

  // ---------- Accessibility
  await check(async () => {
    const hits = $$('img:not([alt])').filter(e => e.getAttribute('role') !== 'presentation' && e.getAttribute('aria-hidden') !== 'true');
    if (hits.length) flag({ rule: 'img-alt-missing', severity: 'high', category: 'Accessibility', title: 'Images have no alt attribute', detail: 'Screen readers cannot describe an image with no alt attribute and may read out the file name instead.', fix: 'Add alt text that describes the image, or alt="" if it is purely decorative.' }, hits);
  });

  await check(async () => {
    const byId = id => document.getElementById(id);
    const named = e => {
      if (clean(e.getAttribute('aria-label'))) return true;
      const lb = e.getAttribute('aria-labelledby'); if (lb && lb.split(/\s+/).some(id => byId(id) && clean(byId(id).textContent))) return true;
      if (clean(e.getAttribute('title'))) return true;
      if (clean(e.textContent)) return true;
      if ([...e.querySelectorAll('img[alt]')].some(i => clean(i.getAttribute('alt')))) return true;
      if ([...e.querySelectorAll('svg [aria-label], svg title')].some(s => clean(s.getAttribute('aria-label') || s.textContent))) return true;
      if (e.tagName === 'INPUT' && (clean(e.value) || clean(e.getAttribute('alt')))) return true;
      if (e.labels && [...e.labels].some(l => clean(l.textContent))) return true;
      return false;
    };
    const hits = $$('a[href],button,[role=button],input[type=submit],input[type=button],input[type=reset],input[type=image]').filter(e => isVisible(e) && e.getAttribute('aria-hidden') !== 'true' && !named(e));
    if (hits.length) flag({ rule: 'no-accessible-name', severity: 'high', category: 'Accessibility', title: 'Links or buttons have no accessible name', detail: 'These controls have no text, aria-label or labelled image, so a screen reader announces them as just "link" or "button".', fix: 'Add visible text or an aria-label that says what the control does.' }, hits, e => ' -> ' + (e.getAttribute('href') || e.tagName.toLowerCase()));
  });

  await check(async () => {
    const byId = id => document.getElementById(id);
    const hits = $$('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]),select,textarea').filter(e => {
      if (!isVisible(e) && e.type !== 'checkbox' && e.type !== 'radio') return false;
      if (clean(e.getAttribute('aria-label')) || clean(e.getAttribute('title'))) return false;
      const lb = e.getAttribute('aria-labelledby'); if (lb && lb.split(/\s+/).some(id => byId(id) && clean(byId(id).textContent))) return false;
      if (e.labels && [...e.labels].some(l => clean(l.textContent))) return false;
      return true;
    });
    if (hits.length) flag({ rule: 'form-label-missing', severity: 'high', category: 'Accessibility', title: 'Form fields have no label', detail: 'These fields have no label element, aria-label or aria-labelledby. A placeholder alone disappears while typing and is not a reliable label.', fix: 'Add a label element linked with for and id, or an aria-label.' }, hits, e => ' (' + (e.type || e.tagName.toLowerCase()) + (e.name ? ' name=' + e.name : '') + ')');
  });

  await check(async () => {
    const map = new Map(); $$('[id]').forEach(e => { if (e.id) (map.get(e.id) || map.set(e.id, []).get(e.id)).push(e); });
    const dups = [...map.entries()].filter(([, l]) => l.length > 1);
    if (dups.length) add({ rule: 'duplicate-id', severity: 'medium', category: 'Accessibility', title: 'The same id is used more than once', detail: 'Ids must be unique. Duplicates break label links, anchor links and scripts that look an element up by id.', fix: 'Rename the repeated ids so each one is unique.', count: dups.length, where: dups.slice(0, 5).map(([id, l]) => `#${id} (x${l.length})`), rect: rectOf(dups[0][1].find(isVisible) || dups[0][1][0]) });
  });

  await check(async () => {
    const hs = $$('h1,h2,h3,h4,h5,h6').filter(isVisible);
    const h1s = hs.filter(h => h.tagName === 'H1');
    if (h1s.length !== 1) add({ rule: 'h1-count', severity: 'medium', category: 'Accessibility', title: h1s.length ? 'Page has more than one h1' : 'Page has no h1', detail: h1s.length ? `The page has ${h1s.length} h1 headings. One main heading keeps the page outline clear.` : 'The page has no visible h1 heading, so there is no main heading for screen readers and search engines.', fix: h1s.length ? 'Keep one h1 and make the others h2 or lower.' : 'Add one h1 that names the page.', count: h1s.length || 1, where: h1s.slice(0, 5).map(label), rect: rectOf(h1s[0]) });
  });

  await check(async () => {
    const hs = $$('h1,h2,h3,h4,h5,h6').filter(isVisible);
    const bad = []; let prev = 0;
    for (const h of hs) { const l = Number(h.tagName[1]); if (prev && l > prev + 1) bad.push([h, prev]); prev = l; }
    if (bad.length) flag({ rule: 'heading-order', severity: 'medium', category: 'Accessibility', title: 'Heading levels skip a step', detail: 'A heading jumps down more than one level (for example h2 to h4), which confuses people who navigate by headings.', fix: 'Use the next level down, and style it with CSS if it needs to look smaller.' }, bad.map(b => b[0]), e => ` (after h${bad.find(b => b[0] === e)[1]})`);
  });

  await check(async () => {
    if (!clean(document.documentElement.getAttribute('lang'))) add({ rule: 'html-lang-missing', severity: 'medium', category: 'Accessibility', title: 'The page does not declare its language', detail: 'The html element has no lang attribute, so screen readers may use the wrong voice and pronunciation.', fix: 'Add lang="en" (or the right code) to the html element.', where: ['html'] });
  });

  await check(async () => {
    const hits = $$('[tabindex]').filter(e => Number(e.getAttribute('tabindex')) > 0);
    if (hits.length) flag({ rule: 'tabindex-positive', severity: 'low', category: 'Accessibility', title: 'A positive tabindex changes the tab order', detail: 'Positive tabindex values pull elements out of the natural order and make keyboard navigation unpredictable.', fix: 'Remove the tabindex or use 0 and order the elements in the HTML.' }, hits, e => ` (tabindex=${e.getAttribute('tabindex')})`);
  });

  await check(async () => {
    const groups = new Map();
    for (const a of $$('a[href]')) {
      if (!isVisible(a)) continue; const t = clean(a.innerText).toLowerCase(); if (t.length < 3) continue;
      let h; try { h = new URL(a.href).href; } catch { continue; }
      if (!groups.has(t)) groups.set(t, new Map()); if (!groups.get(t).has(h)) groups.get(t).set(h, a);
    }
    const dup = [...groups.entries()].filter(([, m]) => m.size > 1);
    if (dup.length) add({ rule: 'link-text-ambiguous', severity: 'low', category: 'Accessibility', title: 'Different links share the same text', detail: 'Links with identical text lead to different places, so people who list links out of context cannot tell them apart.', fix: 'Make each link text specific, or add visually hidden text that names the destination.', count: dup.length, where: dup.slice(0, 5).map(([t, m]) => `"${t.slice(0, 40)}" goes to ${m.size} places`), rect: rectOf([...dup[0][1].values()][0]) });
  });

  await check(async () => {
    const hits = $$('a[target=_blank]').filter(a => !/\b(noopener|noreferrer)\b/i.test(a.getAttribute('rel') || ''));
    if (hits.length) flag({ rule: 'target-blank-noopener', severity: 'low', category: 'Accessibility', title: 'Links open a new tab without rel="noopener"', detail: 'Links that open a new tab should carry rel="noopener" so the new page cannot reach back into this one.', fix: 'Add rel="noopener" to these links.' }, hits, a => ' -> ' + (a.getAttribute('href') || ''));
  });

  // ---------- Content and SEO
  const meta = (k, v) => document.querySelector(`meta[${k}="${v}"]`);
  await check(async () => {
    const t = clean(document.title);
    if (!t) add({ rule: 'title-missing', severity: 'high', category: 'Content and SEO', title: 'The page has no title', detail: 'The title tag is missing or empty. It is the headline in search results and on browser tabs.', fix: 'Add a title of 30 to 60 characters that names the page.', where: ['title'] });
    else if (t.length > 60) add({ rule: 'title-long', severity: 'low', category: 'Content and SEO', title: 'The title is longer than 60 characters', detail: `The title is ${t.length} characters. Search results usually cut it off after about 60.`, fix: 'Shorten the title and put the main words first.', where: ['title "' + t.slice(0, 40) + '"'] });
  });
  await check(async () => {
    const m = meta('name', 'description'), d = clean(m && m.getAttribute('content'));
    if (!d) add({ rule: 'description-missing', severity: 'medium', category: 'Content and SEO', title: 'The page has no meta description', detail: 'Without a description, search engines pick a snippet of their own, which is often a poor summary.', fix: 'Add a meta description of 50 to 160 characters.', where: ['meta[name=description]'] });
    else if (d.length > 160 || d.length < 50) add({ rule: 'description-length', severity: 'low', category: 'Content and SEO', title: d.length > 160 ? 'The meta description is over 160 characters' : 'The meta description is under 50 characters', detail: `The description is ${d.length} characters. Around 50 to 160 shows in full in search results.`, fix: 'Rewrite the description to fit between 50 and 160 characters.', where: ['meta[name=description] "' + d.slice(0, 40) + '"'] });
  });
  await check(async () => {
    const c = document.querySelector('link[rel=canonical]');
    if (!c || !clean(c.getAttribute('href'))) add({ rule: 'canonical-missing', severity: 'low', category: 'Content and SEO', title: 'The page has no canonical link', detail: 'A canonical link tells search engines which address is the main one when the page can be reached several ways.', fix: 'Add a link rel="canonical" with the full address of this page.', where: ['link[rel=canonical]'] });
  });
  await check(async () => {
    const miss = ['og:title', 'og:description', 'og:image'].filter(p => { const m = meta('property', p); return !m || !clean(m.getAttribute('content')); });
    if (miss.length) add({ rule: 'og-missing', severity: 'low', category: 'Content and SEO', title: 'Social sharing tags are missing', detail: 'Without these Open Graph tags, a shared link shows a bare address or a guessed preview.', fix: 'Add the missing og meta tags to the head.', count: miss.length, where: miss.map(p => `meta[property="${p}"]`) });
  });
  await check(async () => {
    if (!meta('name', 'viewport')) add({ rule: 'viewport-missing', severity: 'high', category: 'Content and SEO', title: 'The page has no viewport meta tag', detail: 'Without it, phones render the page at desktop width and shrink it.', fix: 'Add meta name="viewport" content="width=device-width, initial-scale=1".', where: ['meta[name=viewport]'] });
  });
  await check(async () => {
    const bad = $$('script[type="application/ld+json"]').filter(s => { try { JSON.parse(s.textContent); return false; } catch { return true; } });
    if (bad.length) add({ rule: 'jsonld-invalid', severity: 'medium', category: 'Content and SEO', title: 'Structured data does not parse', detail: 'A JSON-LD block contains a syntax error, so search engines will ignore it.', fix: 'Fix the JSON (check for trailing commas and unescaped quotes).', count: bad.length, where: bad.slice(0, 5).map(s => 'script[ld+json] ' + clean(s.textContent).slice(0, 40)) });
  });

  // ---------- Links
  await check(async () => {
    const links = $$('a[href]');
    const here = u => u.origin === location.origin && u.pathname === location.pathname && u.search === location.search;
    const hasId = (doc, id) => { let d = id; try { d = decodeURIComponent(id); } catch { } return !d || d === 'top' || !!doc.getElementById(d) || doc.getElementsByName(d).length > 0; };

    const empty = links.filter(a => { const h = (a.getAttribute('href') || '').trim(); return (h === '' || h === '#' || /^javascript:/i.test(h)) && a.getAttribute('role') !== 'button'; });
    if (empty.length) flag({ rule: 'link-empty-href', severity: 'low', category: 'Links', title: 'Links go nowhere', detail: 'These links have an empty, "#" or javascript: address, so they do nothing without a script and cannot be opened in a new tab.', fix: 'Point each link at a real address, or use a button element for an action.' }, empty, a => ` -> "${a.getAttribute('href')}"`);

    const missing = links.filter(a => { const h = (a.getAttribute('href') || '').trim(); if (h.length < 2 || h[0] !== '#') return false; return !hasId(document, h.slice(1)); });
    if (missing.length) flag({ rule: 'anchor-missing', severity: 'medium', category: 'Links', title: 'Anchor links point at ids that do not exist', detail: 'These links jump to a section of this page, but no element has the matching id.', fix: 'Add the id to the target section or correct the link.' }, missing, a => ' -> ' + a.getAttribute('href'));

    if (!/^https?:$/.test(location.protocol)) return;
    const targets = links.map(a => { try { const u = new URL(a.href); return /^https?:$/.test(u.protocol) && u.origin === location.origin ? { a, u } : null; } catch { return null; } }).filter(Boolean);
    const hashed = targets.filter(t => t.u.hash.length > 1 && (t.a.getAttribute('href') || '')[0] !== '#');
    const needsHtml = new Set(hashed.filter(t => !here(t.u)).map(t => t.u.origin + t.u.pathname + t.u.search));
    const urls = [...new Set(targets.filter(t => !here(t.u)).map(t => t.u.origin + t.u.pathname + t.u.search))].slice(0, 60);
    const res = new Map();
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(6, urls.length) }, async () => {
      while (i < urls.length) {
        const url = urls[i++];
        try {
          const r = await fetch(url, { method: 'GET', credentials: 'same-origin' });
          const entry = { status: r.status, doc: null };
          if (r.ok && needsHtml.has(url) && /html/i.test(r.headers.get('content-type') || '')) entry.doc = new DOMParser().parseFromString(await r.text(), 'text/html');
          else if (r.body && r.body.cancel) r.body.cancel();
          res.set(url, entry);
        } catch (e) { /* network failures are reported by the harness as failed requests */ }
      }
    }));
    const key = u => u.origin + u.pathname + u.search;
    const broken = targets.filter(t => res.has(key(t.u)) && res.get(key(t.u)).status >= 400);
    if (broken.length) flag({ rule: 'link-broken', severity: 'high', category: 'Links', title: 'Links lead to pages that return an error', detail: 'These same-site links returned a 4xx or 5xx status when fetched, so visitors will land on an error page.', fix: 'Correct the address or remove the link.' }, broken.map(t => t.a), a => { const t = broken.find(x => x.a === a); return ` -> ${t.u.pathname}${t.u.search} (${res.get(key(t.u)).status})`; });

    const badHash = hashed.filter(t => { if (here(t.u)) return !hasId(document, t.u.hash.slice(1)); const e = res.get(key(t.u)); return e && e.doc && !hasId(e.doc, t.u.hash.slice(1)); });
    const dedup = badHash.filter(t => !missing.includes(t.a));
    if (dedup.length) flag({ rule: 'link-hash-missing', severity: 'medium', category: 'Links', title: 'Links point at a section that does not exist', detail: 'The page exists, but it has no element with the id given after the # in the link, so the link lands at the top of the page.', fix: 'Add the id to the target page or correct the link.' }, dedup.map(t => t.a), a => ' -> ' + a.getAttribute('href'));
  });

  // ---------- Images
  await check(async () => {
    const hits = $$('img').filter(e => e.complete && e.naturalWidth === 0 && e.currentSrc && e.getClientRects().length);
    if (hits.length) flag({ rule: 'img-broken', severity: 'high', category: 'Images', title: 'Images failed to load', detail: 'These images did not load, so visitors see a broken icon or an empty space.', fix: 'Correct the image path or upload the missing file.' }, hits, e => ' -> ' + (e.getAttribute('src') || e.currentSrc));
  });
  await check(async () => {
    const hits = $$('img').filter(e => (!e.hasAttribute('width') || !e.hasAttribute('height')) && getComputedStyle(e).aspectRatio === 'auto' && e.getClientRects().length);
    if (hits.length) flag({ rule: 'img-size-attrs-missing', severity: 'low', category: 'Images', title: 'Images have no width and height set', detail: 'Without width and height attributes (or a CSS aspect-ratio), the page jumps around as images load.', fix: 'Add width and height attributes that match the image, or set aspect-ratio in CSS.' }, hits);
  });
  await check(async () => {
    const hits = $$('img').filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.naturalWidth > 1000 && e.naturalWidth > 2.5 * r.width && e.naturalHeight > 2.5 * r.height; });
    if (hits.length) flag({ rule: 'img-oversized', severity: 'low', category: 'Images', title: 'Images are much larger than they are shown', detail: 'These files are more than 2.5 times wider and taller than the space they fill, so visitors download more than they need.', fix: 'Export smaller versions, or use srcset to serve a smaller file to small screens.' }, hits, e => { const r = e.getBoundingClientRect(); return ` (${e.naturalWidth}px file shown at ${Math.round(r.width)}px)`; });
  });

  // ---------- Facts
  let facts = {};
  await check(async () => {
    const m = meta('name', 'description'), c = document.querySelector('link[rel=canonical]'), h1 = document.querySelector('h1');
    facts = {
      title: clean(document.title), description: clean(m && m.getAttribute('content')), h1: clean(h1 && h1.textContent),
      lang: clean(document.documentElement.getAttribute('lang')), canonical: clean(c && c.getAttribute('href')),
      wordCount: clean(document.body.innerText).split(' ').filter(Boolean).length,
      elements: document.getElementsByTagName('*').length, images: $$('img').length, links: $$('a[href]').length
    };
  });
  return { issues, facts };
}
