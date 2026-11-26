async (color) => {
  // Audits one page in place and returns { issues, facts }. Each check is independent: one
  // that throws is skipped and the rest still run. `color` is the shared helper set from color.js.

  const PHONE_MAX_WIDTH = 500;          // below this the viewport is treated as a phone
  const MIN_TAP_TARGET_PX = 24;         // WCAG 2.2 target size (minimum)
  const TINY_TAP_TARGET_PX = 16;        // below this a target is a real usability problem, not a nuisance
  const MIN_EDGE_GUTTER_PX = 8;
  const MIN_GUTTER_TEXT_LENGTH = 15;    // shorter text is a label, not a paragraph worth a gutter
  const SCREEN_READER_ONLY_PX = 4;      // a box this small is the visually-hidden pattern, on purpose
  const OVERFLOW_TOLERANCE_PX = 1;      // sub-pixel rounding
  const MAX_WHERE = 5;                  // examples listed per issue
  const MAX_SNIPPET = 40;
  const MAX_TITLE_LENGTH = 60;
  const MIN_DESCRIPTION_LENGTH = 50;
  const MAX_DESCRIPTION_LENGTH = 160;
  const MAX_LINKS_FETCHED = 60;         // bounds the time and load of the link check
  const FETCH_CONCURRENCY = 6;
  const OVERSIZED_IMAGE_FACTOR = 2.5;   // an image this many times larger than shown wastes bandwidth
  const OVERSIZED_IMAGE_MIN_PX = 1000;  // smaller files are cheap whatever their ratio
  // Fetching these with the visitor's session could change data or end the session, so the
  // link check never requests them.
  const SIDE_EFFECT_LINK = /log[-_]?out|sign[-_]?out|sign[-_]?off|delete|remove|unsubscribe/i;

  const viewportWidth = window.__w || innerWidth;
  const issues = [];
  const all = selector => [...document.querySelectorAll(selector)];
  const clean = text => (text || '').replace(/\s+/g, ' ').trim();

  const selectorOf = element => {
    const firstClass = typeof element.className === 'string' ? element.className.trim().split(/\s+/)[0] : '';
    return element.tagName.toLowerCase() + (firstClass ? '.' + firstClass : '');
  };
  const describe = element => {
    const text = clean(element.innerText ?? element.textContent)
      || clean(element.getAttribute('aria-label'))
      || clean(element.getAttribute('alt'))
      || (element.getAttribute('src') || '').split('/').pop().split('?')[0]
      || (element.id ? '#' + element.id : '');
    return selectorOf(element) + (text ? ` "${text.slice(0, MAX_SNIPPET)}"` : '');
  };
  const isVisible = element => {
    const box = element.getBoundingClientRect();
    if (!box.width && !box.height) return false;
    const style = getComputedStyle(element);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const rectOf = element => {
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return box.width || box.height ? { y: Math.round(box.top + scrollY), h: Math.round(box.height) } : null;
  };
  const isClippedByAncestor = element => {
    for (let parent = element.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowX !== 'visible') return true;
    }
    return false;
  };
  const hasOwnText = element => [...element.childNodes].some(node => node.nodeType === 3 && node.textContent.trim());
  const ownTextLength = element => [...element.childNodes]
    .filter(node => node.nodeType === 3)
    .reduce((total, node) => total + node.textContent.trim().length, 0);
  const meta = (attribute, value) => document.querySelector(`meta[${attribute}="${value}"]`);

  const addIssue = issue => issues.push({ where: [], count: 1, rect: null, ...issue });
  /** Report `elements` under `base`; `detailFor(element)` adds a suffix to each example line. */
  const flag = (base, elements, detailFor) => addIssue({
    ...base,
    count: base.count ?? elements.length,
    where: elements.slice(0, MAX_WHERE).map(element => describe(element) + (detailFor ? detailFor(element) : '')),
    rect: rectOf(elements.find(isVisible) || elements[0]),
  });
  const rangeText = element => {
    const box = element.getBoundingClientRect();
    return ` (${Math.round(box.left)} to ${Math.round(box.right)}px)`;
  };

  // ---------- Layout

  function checkHorizontalOverflow() {
    const scrollWidth = document.documentElement.scrollWidth;
    if (scrollWidth <= viewportWidth + OVERFLOW_TOLERANCE_PX) return;
    const overflowing = all('body *').filter(element => {
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height) return false;
      if (box.right <= viewportWidth + OVERFLOW_TOLERANCE_PX && box.left >= -OVERFLOW_TOLERANCE_PX) return false;
      const style = getComputedStyle(element);
      if (style.position === 'fixed' || style.visibility === 'hidden' || style.display === 'none') return false;
      return !isClippedByAncestor(element);
    });
    const members = new Set(overflowing);
    const outermost = overflowing.filter(element => !members.has(element.parentElement));
    flag({
      rule: 'layout-overflow-x', severity: 'high', category: 'Layout', title: 'Page scrolls sideways',
      detail: `The page is ${scrollWidth}px wide in a ${viewportWidth}px viewport, so visitors can scroll horizontally.`,
      fix: 'Constrain the widest element listed below with max-width:100% or let it wrap.',
      count: outermost.length || 1,
    }, outermost.length ? outermost : [document.body], rangeText);
  }

  function checkClippedText() {
    const clipped = all('body *').filter(element => {
      if (!hasOwnText(element) || element.clientWidth <= SCREEN_READER_ONLY_PX || element.clientHeight <= SCREEN_READER_ONLY_PX) return false;
      if (element.scrollWidth <= element.clientWidth + OVERFLOW_TOLERANCE_PX) return false;
      const style = getComputedStyle(element);
      if (!['hidden', 'clip'].includes(style.overflowX) || style.textOverflow === 'ellipsis' || style.display === 'inline') return false;
      return isVisible(element);
    });
    if (!clipped.length) return;
    flag({
      rule: 'text-clipped', severity: 'medium', category: 'Layout', title: 'Text is cut off by its own box',
      detail: 'The text is wider than the box that holds it and the box hides the overflow, so part of the text cannot be read.',
      fix: 'Allow the text to wrap or widen the box.',
    }, clipped, element => ` (${element.scrollWidth}px of text in ${element.clientWidth}px)`);
  }

  function checkEdgeGutter() {
    if (viewportWidth >= PHONE_MAX_WIDTH) return;
    const cramped = all('p,h1,h2,h3,h4,h5,h6,li,blockquote,figcaption,dd,dt,td,label').filter(element => {
      if (ownTextLength(element) < MIN_GUTTER_TEXT_LENGTH || !isVisible(element)) return false;
      const style = getComputedStyle(element);
      if (style.display === 'inline' || style.position === 'fixed') return false;
      const box = element.getBoundingClientRect();
      // Anything reaching past the screen is an off-screen carousel slide or an overflow problem, reported elsewhere.
      if (box.width > viewportWidth + OVERFLOW_TOLERANCE_PX || box.right > viewportWidth + OVERFLOW_TOLERANCE_PX || box.left < -OVERFLOW_TOLERANCE_PX) return false;
      const textLeft = box.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
      const textRight = box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
      return textLeft < MIN_EDGE_GUTTER_PX || textRight > viewportWidth - MIN_EDGE_GUTTER_PX;
    });
    if (!cramped.length) return;
    flag({
      rule: 'edge-gutter', severity: 'low', category: 'Layout', title: 'Text sits close to the screen edge',
      detail: `Text blocks start or end less than ${MIN_EDGE_GUTTER_PX}px from the edge of a ${viewportWidth}px screen, which feels cramped and is easy to clip on rounded screens.`,
      fix: 'Add at least 16px of side padding to the container.',
    }, cramped, rangeText);
  }

  function checkTapTargets() {
    if (viewportWidth >= PHONE_MAX_WIDTH) return;
    const small = all('a[href],button,input:not([type=hidden]),select,textarea,[role=button],summary').filter(element => {
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || (box.width <= 1 && box.height <= 1) || box.right < 0 || box.left > viewportWidth) return false;
      if (box.width >= MIN_TAP_TARGET_PX && box.height >= MIN_TAP_TARGET_PX) return false;
      if (!isVisible(element) || element.disabled) return false;
      // A link inside a sentence is sized by its text, and WCAG exempts it.
      const insideSentence = element.tagName === 'A' && element.parentElement
        && [...element.parentElement.childNodes].some(node => node.nodeType === 3 && node.textContent.trim());
      return !insideSentence;
    });
    if (!small.length) return;
    const tiny = small.some(element => {
      const box = element.getBoundingClientRect();
      return Math.min(box.width, box.height) < TINY_TAP_TARGET_PX;
    });
    flag({
      rule: 'tap-target-small', severity: tiny ? 'medium' : 'low', category: 'Layout', title: 'Tap targets are smaller than 24px',
      detail: 'Buttons, links or fields measure under 24px in at least one direction, which makes them hard to hit on a phone.',
      fix: 'Give each one a minimum size of 24px (44px is better) with padding.',
    }, small, element => {
      const box = element.getBoundingClientRect();
      return ` (${Math.round(box.width)}x${Math.round(box.height)}px)`;
    });
  }

  // ---------- Contrast

  async function checkContrast() {
    const groups = new Map();
    await color.scanText((element, node, found) => {
      if (!found.fails) return;
      const key = color.hex(found.fg) + color.hex(found.bg) + selectorOf(element);
      if (!groups.has(key)) groups.set(key, { element, ratio: +found.ratio.toFixed(2), needed: found.needed, image: found.image, count: 0 });
      groups.get(key).count++;
    });
    const worstFirst = [...groups.values()].sort((first, second) => first.ratio - second.ratio);
    const report = (list, base) => addIssue({
      ...base,
      count: list.reduce((total, item) => total + item.count, 0),
      where: list.slice(0, MAX_WHERE).map(item => `${describe(item.element)} (${item.ratio}:1, needs ${item.needed}:1)`),
      rect: rectOf(list.map(item => item.element).find(isVisible) || list[0].element),
    });
    const solid = worstFirst.filter(item => !item.image);
    const overImage = worstFirst.filter(item => item.image);
    if (solid.length) report(solid, {
      rule: 'contrast-fail', severity: solid[0].ratio < 3 ? 'high' : 'medium', category: 'Accessibility', title: 'Text does not have enough contrast',
      detail: 'The text colour is too close to the background colour behind it. WCAG AA asks for 4.5:1, or 3:1 for large text.',
      fix: 'Darken the text or lighten the background until the ratio passes.',
    });
    if (overImage.length) report(overImage, {
      rule: 'contrast-gradient', severity: 'low', category: 'Accessibility', title: 'Text over a gradient or image needs a look by eye',
      detail: 'The text was measured against the weakest colour stop of the gradient behind it and came in below the AA ratio. The real result depends on where the text sits.',
      fix: 'Check the text by eye and darken the gradient behind it if it is hard to read.',
    });
  }

  // ---------- Accessibility

  function checkImageAlt() {
    const missing = all('img:not([alt])').filter(img => img.getAttribute('role') !== 'presentation' && img.getAttribute('aria-hidden') !== 'true');
    if (!missing.length) return;
    flag({
      rule: 'img-alt-missing', severity: 'high', category: 'Accessibility', title: 'Images have no alt attribute',
      detail: 'Screen readers cannot describe an image with no alt attribute and may read out the file name instead.',
      fix: 'Add alt text that describes the image, or alt="" if it is purely decorative.',
    }, missing);
  }

  const labelledByText = element => {
    const ids = element.getAttribute('aria-labelledby');
    return Boolean(ids) && ids.split(/\s+/).some(id => document.getElementById(id) && clean(document.getElementById(id).textContent));
  };

  function hasAccessibleName(element) {
    if (clean(element.getAttribute('aria-label')) || labelledByText(element) || clean(element.getAttribute('title'))) return true;
    if (clean(element.textContent)) return true;
    if ([...element.querySelectorAll('img[alt]')].some(img => clean(img.getAttribute('alt')))) return true;
    if ([...element.querySelectorAll('svg [aria-label], svg title')].some(node => clean(node.getAttribute('aria-label') || node.textContent))) return true;
    if (element.tagName === 'INPUT' && (clean(element.value) || clean(element.getAttribute('alt')))) return true;
    return Boolean(element.labels && [...element.labels].some(label => clean(label.textContent)));
  }

  function checkAccessibleNames() {
    const unnamed = all('a[href],button,[role=button],input[type=submit],input[type=button],input[type=reset],input[type=image]')
      .filter(element => isVisible(element) && element.getAttribute('aria-hidden') !== 'true' && !hasAccessibleName(element));
    if (!unnamed.length) return;
    flag({
      rule: 'no-accessible-name', severity: 'high', category: 'Accessibility', title: 'Links or buttons have no accessible name',
      detail: 'These controls have no text, aria-label or labelled image, so a screen reader announces them as just "link" or "button".',
      fix: 'Add visible text or an aria-label that says what the control does.',
    }, unnamed, element => ' -> ' + (element.getAttribute('href') || element.tagName.toLowerCase()));
  }

  function checkFormLabels() {
    const unlabelled = all('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]),select,textarea').filter(element => {
      if (!isVisible(element) && element.type !== 'checkbox' && element.type !== 'radio') return false;
      if (clean(element.getAttribute('aria-label')) || clean(element.getAttribute('title')) || labelledByText(element)) return false;
      return !(element.labels && [...element.labels].some(label => clean(label.textContent)));
    });
    if (!unlabelled.length) return;
    flag({
      rule: 'form-label-missing', severity: 'high', category: 'Accessibility', title: 'Form fields have no label',
      detail: 'These fields have no label element, aria-label or aria-labelledby. A placeholder alone disappears while typing and is not a reliable label.',
      fix: 'Add a label element linked with for and id, or an aria-label.',
    }, unlabelled, element => ` (${element.type || element.tagName.toLowerCase()}${element.name ? ' name=' + element.name : ''})`);
  }

  function checkDuplicateIds() {
    const byId = new Map();
    for (const element of all('[id]')) {
      if (!element.id) continue;
      if (!byId.has(element.id)) byId.set(element.id, []);
      byId.get(element.id).push(element);
    }
    const duplicated = [...byId.entries()].filter(([, elements]) => elements.length > 1);
    if (!duplicated.length) return;
    addIssue({
      rule: 'duplicate-id', severity: 'medium', category: 'Accessibility', title: 'The same id is used more than once',
      detail: 'Ids must be unique. Duplicates break label links, anchor links and scripts that look an element up by id.',
      fix: 'Rename the repeated ids so each one is unique.',
      count: duplicated.length,
      where: duplicated.slice(0, MAX_WHERE).map(([id, elements]) => `#${id} (x${elements.length})`),
      rect: rectOf(duplicated[0][1].find(isVisible) || duplicated[0][1][0]),
    });
  }

  const visibleHeadings = () => all('h1,h2,h3,h4,h5,h6').filter(isVisible);

  function checkH1Count() {
    const h1s = visibleHeadings().filter(heading => heading.tagName === 'H1');
    if (h1s.length === 1) return;
    addIssue({
      rule: 'h1-count', severity: 'medium', category: 'Accessibility',
      title: h1s.length ? 'Page has more than one h1' : 'Page has no h1',
      detail: h1s.length
        ? `The page has ${h1s.length} h1 headings. One main heading keeps the page outline clear.`
        : 'The page has no visible h1 heading, so there is no main heading for screen readers and search engines.',
      fix: h1s.length ? 'Keep one h1 and make the others h2 or lower.' : 'Add one h1 that names the page.',
      count: h1s.length || 1,
      where: h1s.slice(0, MAX_WHERE).map(describe),
      rect: rectOf(h1s[0]),
    });
  }

  function checkHeadingOrder() {
    const skipped = [];   // [heading, level it followed]
    let previous = 0;
    for (const heading of visibleHeadings()) {
      const level = Number(heading.tagName[1]);
      if (previous && level > previous + 1) skipped.push([heading, previous]);
      previous = level;
    }
    if (!skipped.length) return;
    flag({
      rule: 'heading-order', severity: 'medium', category: 'Accessibility', title: 'Heading levels skip a step',
      detail: 'A heading jumps down more than one level (for example h2 to h4), which confuses people who navigate by headings.',
      fix: 'Use the next level down, and style it with CSS if it needs to look smaller.',
    }, skipped.map(([heading]) => heading), heading => ` (after h${skipped.find(([found]) => found === heading)[1]})`);
  }

  function checkLanguage() {
    if (clean(document.documentElement.getAttribute('lang'))) return;
    addIssue({
      rule: 'html-lang-missing', severity: 'medium', category: 'Accessibility', title: 'The page does not declare its language',
      detail: 'The html element has no lang attribute, so screen readers may use the wrong voice and pronunciation.',
      fix: 'Add lang="en" (or the right code) to the html element.',
      where: ['html'],
    });
  }

  function checkPositiveTabindex() {
    const positive = all('[tabindex]').filter(element => Number(element.getAttribute('tabindex')) > 0);
    if (!positive.length) return;
    flag({
      rule: 'tabindex-positive', severity: 'low', category: 'Accessibility', title: 'A positive tabindex changes the tab order',
      detail: 'Positive tabindex values pull elements out of the natural order and make keyboard navigation unpredictable.',
      fix: 'Remove the tabindex or use 0 and order the elements in the HTML.',
    }, positive, element => ` (tabindex=${element.getAttribute('tabindex')})`);
  }

  function checkAmbiguousLinkText() {
    const destinationsByText = new Map();   // link text -> Map(destination -> first link)
    for (const link of all('a[href]')) {
      const text = clean(link.innerText).toLowerCase();
      if (!isVisible(link) || text.length < 3) continue;
      let destination;
      try { destination = new URL(link.href).href; } catch { continue; }
      if (!destinationsByText.has(text)) destinationsByText.set(text, new Map());
      if (!destinationsByText.get(text).has(destination)) destinationsByText.get(text).set(destination, link);
    }
    const ambiguous = [...destinationsByText.entries()].filter(([, destinations]) => destinations.size > 1);
    if (!ambiguous.length) return;
    addIssue({
      rule: 'link-text-ambiguous', severity: 'low', category: 'Accessibility', title: 'Different links share the same text',
      detail: 'Links with identical text lead to different places, so people who list links out of context cannot tell them apart.',
      fix: 'Make each link text specific, or add visually hidden text that names the destination.',
      count: ambiguous.length,
      where: ambiguous.slice(0, MAX_WHERE).map(([text, destinations]) => `"${text.slice(0, MAX_SNIPPET)}" goes to ${destinations.size} places`),
      rect: rectOf([...ambiguous[0][1].values()][0]),
    });
  }

  function checkTargetBlank() {
    const unsafe = all('a[target=_blank]').filter(link => !/\b(noopener|noreferrer)\b/i.test(link.getAttribute('rel') || ''));
    if (!unsafe.length) return;
    flag({
      rule: 'target-blank-noopener', severity: 'low', category: 'Accessibility', title: 'Links open a new tab without rel="noopener"',
      detail: 'Links that open a new tab should carry rel="noopener" so the new page cannot reach back into this one.',
      fix: 'Add rel="noopener" to these links.',
    }, unsafe, link => ' -> ' + (link.getAttribute('href') || ''));
  }

  // ---------- Content and SEO

  function checkTitle() {
    const title = clean(document.title);
    if (!title) {
      addIssue({
        rule: 'title-missing', severity: 'high', category: 'Content and SEO', title: 'The page has no title',
        detail: 'The title tag is missing or empty. It is the headline in search results and on browser tabs.',
        fix: 'Add a title of 30 to 60 characters that names the page.', where: ['title'],
      });
    } else if (title.length > MAX_TITLE_LENGTH) {
      addIssue({
        rule: 'title-long', severity: 'low', category: 'Content and SEO', title: `The title is longer than ${MAX_TITLE_LENGTH} characters`,
        detail: `The title is ${title.length} characters. Search results usually cut it off after about ${MAX_TITLE_LENGTH}.`,
        fix: 'Shorten the title and put the main words first.', where: [`title "${title.slice(0, MAX_SNIPPET)}"`],
      });
    }
  }

  function checkDescription() {
    const tag = meta('name', 'description');
    const description = clean(tag && tag.getAttribute('content'));
    if (!description) {
      addIssue({
        rule: 'description-missing', severity: 'medium', category: 'Content and SEO', title: 'The page has no meta description',
        detail: 'Without a description, search engines pick a snippet of their own, which is often a poor summary.',
        fix: `Add a meta description of ${MIN_DESCRIPTION_LENGTH} to ${MAX_DESCRIPTION_LENGTH} characters.`, where: ['meta[name=description]'],
      });
    } else if (description.length > MAX_DESCRIPTION_LENGTH || description.length < MIN_DESCRIPTION_LENGTH) {
      const tooLong = description.length > MAX_DESCRIPTION_LENGTH;
      addIssue({
        rule: 'description-length', severity: 'low', category: 'Content and SEO',
        title: tooLong ? `The meta description is over ${MAX_DESCRIPTION_LENGTH} characters` : `The meta description is under ${MIN_DESCRIPTION_LENGTH} characters`,
        detail: `The description is ${description.length} characters. Around ${MIN_DESCRIPTION_LENGTH} to ${MAX_DESCRIPTION_LENGTH} shows in full in search results.`,
        fix: `Rewrite the description to fit between ${MIN_DESCRIPTION_LENGTH} and ${MAX_DESCRIPTION_LENGTH} characters.`,
        where: [`meta[name=description] "${description.slice(0, MAX_SNIPPET)}"`],
      });
    }
  }

  function checkCanonical() {
    const link = document.querySelector('link[rel=canonical]');
    if (link && clean(link.getAttribute('href'))) return;
    addIssue({
      rule: 'canonical-missing', severity: 'low', category: 'Content and SEO', title: 'The page has no canonical link',
      detail: 'A canonical link tells search engines which address is the main one when the page can be reached several ways.',
      fix: 'Add a link rel="canonical" with the full address of this page.', where: ['link[rel=canonical]'],
    });
  }

  function checkOpenGraph() {
    const missing = ['og:title', 'og:description', 'og:image'].filter(property => {
      const tag = meta('property', property);
      return !tag || !clean(tag.getAttribute('content'));
    });
    if (!missing.length) return;
    addIssue({
      rule: 'og-missing', severity: 'low', category: 'Content and SEO', title: 'Social sharing tags are missing',
      detail: 'Without these Open Graph tags, a shared link shows a bare address or a guessed preview.',
      fix: 'Add the missing og meta tags to the head.',
      count: missing.length, where: missing.map(property => `meta[property="${property}"]`),
    });
  }

  function checkViewportMeta() {
    if (meta('name', 'viewport')) return;
    addIssue({
      rule: 'viewport-missing', severity: 'high', category: 'Content and SEO', title: 'The page has no viewport meta tag',
      detail: 'Without it, phones render the page at desktop width and shrink it.',
      fix: 'Add meta name="viewport" content="width=device-width, initial-scale=1".', where: ['meta[name=viewport]'],
    });
  }

  function checkStructuredData() {
    const invalid = all('script[type="application/ld+json"]').filter(script => {
      try { JSON.parse(script.textContent); return false; } catch { return true; }
    });
    if (!invalid.length) return;
    addIssue({
      rule: 'jsonld-invalid', severity: 'medium', category: 'Content and SEO', title: 'Structured data does not parse',
      detail: 'A JSON-LD block contains a syntax error, so search engines will ignore it.',
      fix: 'Fix the JSON (check for trailing commas and unescaped quotes).',
      count: invalid.length, where: invalid.slice(0, MAX_WHERE).map(script => 'script[ld+json] ' + clean(script.textContent).slice(0, MAX_SNIPPET)),
    });
  }

  // ---------- Links

  /** Is `id` a target on this page? `#top` is always valid: browsers scroll to the top for it. */
  const hasTarget = (doc, id) => {
    let name = id;
    try { name = decodeURIComponent(id); } catch { /* use it as written */ }
    return !name || name === 'top' || Boolean(doc.getElementById(name)) || doc.getElementsByName(name).length > 0;
  };
  const withoutHash = url => url.origin + url.pathname + url.search;
  const isHere = url => url.origin === location.origin && url.pathname === location.pathname && url.search === location.search;

  /** Fetch each URL once, a few at a time. A request that fails outright is recorded with status 0. */
  async function fetchAll(urls, needsDocument) {
    const results = new Map();
    let next = 0;
    const worker = async () => {
      while (next < urls.length) {
        const url = urls[next++];
        const entry = { status: 0, doc: null };
        try {
          const response = await fetch(url, { method: 'GET', credentials: 'same-origin' });
          entry.status = response.status;
          if (response.ok && needsDocument.has(url) && /html/i.test(response.headers.get('content-type') || '')) {
            entry.doc = new DOMParser().parseFromString(await response.text(), 'text/html');
          } else if (response.body && response.body.cancel) {
            response.body.cancel();
          }
        } catch { /* leaves status 0: no answer */ }
        results.set(url, entry);
      }
    };
    await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, urls.length) }, worker));
    return results;
  }

  async function checkLinks() {
    const links = all('a[href]');
    const hrefOf = link => (link.getAttribute('href') || '').trim();

    const goNowhere = links.filter(link => {
      const href = hrefOf(link);
      return (href === '' || href === '#' || /^javascript:/i.test(href)) && link.getAttribute('role') !== 'button';
    });
    if (goNowhere.length) flag({
      rule: 'link-empty-href', severity: 'low', category: 'Links', title: 'Links go nowhere',
      detail: 'These links have an empty, "#" or javascript: address, so they do nothing without a script and cannot be opened in a new tab.',
      fix: 'Point each link at a real address, or use a button element for an action.',
    }, goNowhere, link => ` -> "${link.getAttribute('href')}"`);

    const missingAnchor = links.filter(link => {
      const href = hrefOf(link);
      return href.length >= 2 && href[0] === '#' && !hasTarget(document, href.slice(1));
    });
    if (missingAnchor.length) flag({
      rule: 'anchor-missing', severity: 'medium', category: 'Links', title: 'Anchor links point at ids that do not exist',
      detail: 'These links jump to a section of this page, but no element has the matching id.',
      fix: 'Add the id to the target section or correct the link.',
    }, missingAnchor, link => ' -> ' + link.getAttribute('href'));

    if (!/^https?:$/.test(location.protocol)) return;
    const sameSite = links.map(link => {
      try {
        const url = new URL(link.href);
        return /^https?:$/.test(url.protocol) && url.origin === location.origin ? { link, url } : null;
      } catch { return null; }
    }).filter(Boolean);
    const withHash = sameSite.filter(item => item.url.hash.length > 1 && hrefOf(item.link)[0] !== '#');
    const needsDocument = new Set(withHash.filter(item => !isHere(item.url)).map(item => withoutHash(item.url)));
    const urls = [...new Set(sameSite
      .filter(item => !isHere(item.url) && !SIDE_EFFECT_LINK.test(item.url.pathname + item.url.search))
      .map(item => withoutHash(item.url)))].slice(0, MAX_LINKS_FETCHED);
    const fetched = await fetchAll(urls, needsDocument);

    const broken = sameSite.filter(item => {
      const result = fetched.get(withoutHash(item.url));
      return result && (result.status === 0 || result.status >= 400);
    });
    if (broken.length) flag({
      rule: 'link-broken', severity: 'high', category: 'Links', title: 'Links lead to pages that return an error',
      detail: 'These same-site links returned a 4xx or 5xx status, or did not answer, when fetched, so visitors will land on an error page.',
      fix: 'Correct the address or remove the link.',
    }, broken.map(item => item.link), link => {
      const item = broken.find(candidate => candidate.link === link);
      const status = fetched.get(withoutHash(item.url)).status;
      return ` -> ${item.url.pathname}${item.url.search} (${status || 'no answer'})`;
    });

    const badHash = withHash.filter(item => {
      if (isHere(item.url)) return !hasTarget(document, item.url.hash.slice(1));
      const result = fetched.get(withoutHash(item.url));
      return result && result.doc && !hasTarget(result.doc, item.url.hash.slice(1));
    }).filter(item => !missingAnchor.includes(item.link));
    if (badHash.length) flag({
      rule: 'link-hash-missing', severity: 'medium', category: 'Links', title: 'Links point at a section that does not exist',
      detail: 'The page exists, but it has no element with the id given after the # in the link, so the link lands at the top of the page.',
      fix: 'Add the id to the target page or correct the link.',
    }, badHash.map(item => item.link), link => ' -> ' + link.getAttribute('href'));
  }

  // ---------- Images

  function checkBrokenImages() {
    const broken = all('img').filter(img => img.complete && img.naturalWidth === 0 && img.currentSrc && img.getClientRects().length);
    if (!broken.length) return;
    flag({
      rule: 'img-broken', severity: 'high', category: 'Images', title: 'Images failed to load',
      detail: 'These images did not load, so visitors see a broken icon or an empty space.',
      fix: 'Correct the image path or upload the missing file.',
    }, broken, img => ' -> ' + (img.getAttribute('src') || img.currentSrc));
  }

  function checkImageSizeAttributes() {
    const unsized = all('img').filter(img => (!img.hasAttribute('width') || !img.hasAttribute('height'))
      && getComputedStyle(img).aspectRatio === 'auto' && img.getClientRects().length);
    if (!unsized.length) return;
    flag({
      rule: 'img-size-attrs-missing', severity: 'low', category: 'Images', title: 'Images have no width and height set',
      detail: 'Without width and height attributes (or a CSS aspect-ratio), the page jumps around as images load.',
      fix: 'Add width and height attributes that match the image, or set aspect-ratio in CSS.',
    }, unsized);
  }

  function checkOversizedImages() {
    const oversized = all('img').filter(img => {
      const box = img.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && img.naturalWidth > OVERSIZED_IMAGE_MIN_PX
        && img.naturalWidth > OVERSIZED_IMAGE_FACTOR * box.width && img.naturalHeight > OVERSIZED_IMAGE_FACTOR * box.height;
    });
    if (!oversized.length) return;
    flag({
      rule: 'img-oversized', severity: 'low', category: 'Images', title: 'Images are much larger than they are shown',
      detail: `These files are more than ${OVERSIZED_IMAGE_FACTOR} times wider and taller than the space they fill, so visitors download more than they need.`,
      fix: 'Export smaller versions, or use srcset to serve a smaller file to small screens.',
    }, oversized, img => ` (${img.naturalWidth}px file shown at ${Math.round(img.getBoundingClientRect().width)}px)`);
  }

  // The order here is the order issues are listed in within one severity and category.
  const CHECKS = [
    checkHorizontalOverflow, checkClippedText, checkEdgeGutter, checkTapTargets, checkContrast,
    checkImageAlt, checkAccessibleNames, checkFormLabels, checkDuplicateIds, checkH1Count, checkHeadingOrder,
    checkLanguage, checkPositiveTabindex, checkAmbiguousLinkText, checkTargetBlank,
    checkTitle, checkDescription, checkCanonical, checkOpenGraph, checkViewportMeta, checkStructuredData,
    checkLinks, checkBrokenImages, checkImageSizeAttributes, checkOversizedImages,
  ];
  for (const check of CHECKS) {
    try { await check(); } catch { /* one failing check must not lose the rest */ }
  }

  const description = meta('name', 'description');
  const canonical = document.querySelector('link[rel=canonical]');
  const h1 = document.querySelector('h1');
  const facts = {
    title: clean(document.title),
    description: clean(description && description.getAttribute('content')),
    h1: clean(h1 && h1.textContent),
    lang: clean(document.documentElement.getAttribute('lang')),
    canonical: clean(canonical && canonical.getAttribute('href')),
    wordCount: clean(document.body.innerText).split(' ').filter(Boolean).length,
    elements: document.getElementsByTagName('*').length,
    images: all('img').length,
    links: all('a[href]').length,
  };
  return { issues, facts };
}
