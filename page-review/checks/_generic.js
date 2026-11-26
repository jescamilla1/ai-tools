async () => {
  // Behaviour checks that apply to any page. Each returns { label, desc, pass, observed }.
  // Page-specific checks live beside this file, named after the page: home.js, about.js, groundwork-tools.js.
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const out = {};

  // The first visible toggle button in the header or navigation (a menu button, usually): clicking it must flip aria-expanded.
  const menu = $$('header button[aria-expanded], nav button[aria-expanded], [role=banner] button[aria-expanded], button[aria-expanded][aria-controls]').find(b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !b.disabled; });
  if (menu) {
    scrollTo(0, 0);
    const name = (menu.getAttribute('aria-label') || menu.textContent || 'toggle').trim().replace(/\s+/g, ' ').slice(0, 30);
    const start = menu.getAttribute('aria-expanded'); menu.click(); await sleep(400); const after = menu.getAttribute('aria-expanded'); menu.click(); await sleep(400); const end = menu.getAttribute('aria-expanded');
    out.menuToggle = { label: 'Menu button', desc: 'Clicking the first toggle button in the header opens it, and clicking again closes it.', pass: after !== start && end === start, observed: `"${name}" aria-expanded: ${start} → ${after} → ${end}` };
  }

  const details = $$('details').filter(d => d.querySelector('summary') && d.getBoundingClientRect().height);
  if (details.length) {
    const d = details.find(x => !x.open) || details[0]; const was = d.open; d.scrollIntoView({ block: 'center' }); d.querySelector('summary').click(); await sleep(250); const toggled = d.open !== was; d.querySelector('summary').click(); await sleep(150);
    out.disclosure = { label: 'Expandable answers', desc: 'Clicking a question opens it.', pass: toggled, observed: `${details.length} on the page · first closed one ${toggled ? 'opens' : 'does not open'} on click` };
  }

  const anchors = $$('a[href^="#"]').filter(a => a.getAttribute('href').length > 1 && a.getBoundingClientRect().width);
  if (anchors.length) {
    // `#top` is valid with no matching id (browsers scroll to the top for it), as in the audit.
    const hasTarget = href => { let id = href.slice(1); try { id = decodeURIComponent(id); } catch { /* use it as written */ } return id === 'top' || !!document.getElementById(id) || document.getElementsByName(id).length > 0; };
    const dead = [...new Set(anchors.filter(a => !hasTarget(a.getAttribute('href'))).map(a => a.getAttribute('href')))];
    out.anchors = { label: 'In-page links', desc: 'Every link to a part of this page has a target.', pass: !dead.length, observed: dead.length ? `no target for ${dead.join(', ')}` : `${anchors.length} links, all have a target` };
  }

  const broken = $$('img').filter(i => i.getAttribute('src') && i.complete && i.naturalWidth === 0).map(i => i.getAttribute('src'));
  if ($$('img').length) out.images = { label: 'Images load', desc: 'No image on the page is broken.', pass: !broken.length, observed: broken.length ? `broken: ${broken.join(', ')}` : `${$$('img').length} images loaded` };

  scrollTo(0, 0);
  return out;
}
