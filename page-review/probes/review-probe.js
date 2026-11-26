async (color) => {
  // Measurements taken on both versions of a page so they can be compared: overflow, text
  // contrast, and the computed styles of headings, buttons, sections and form fields.
  // `color` is the shared helper set from color.js.

  const MAX_OFFENDERS = 5;        // enough to point at the cause of an overflow
  const MAX_FAILING_TEXT = 20;    // the report lists the worst few, not every instance
  const MAX_LANDMARKS = 260;      // bounds the size of data.json on very large pages
  const MAX_VALUE_LENGTH = 110;   // long values (shadows, gradients) are cut for the report
  const SNIPPET_LENGTH = 40;
  const LABEL_LENGTH = 70;
  const OVERFLOW_TOLERANCE_PX = 1; // sub-pixel rounding makes some pages one pixel wider than the window

  const viewportWidth = window.__w || innerWidth;
  const root = document.documentElement;

  const labelOf = element => {
    const firstClass = typeof element.className === 'string' ? element.className.trim().split(/\s+/)[0] : '';
    return element.tagName.toLowerCase() + (firstClass ? '.' + firstClass : '');
  };

  const isClipped = element => {
    for (let parent = element.parentElement; parent && parent !== document.body && parent !== root; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowX !== 'visible') return true;
    }
    return false;
  };

  /** Elements that stick out past the right edge and are not inside a clipped or scrolling box. */
  const findOffenders = () => [...document.body.querySelectorAll('*')]
    .filter(element => {
      const box = element.getBoundingClientRect();
      return box.width && box.right > viewportWidth + OVERFLOW_TOLERANCE_PX && !isClipped(element);
    })
    .slice(0, MAX_OFFENDERS)
    .map(labelOf);

  const measureContrast = async () => {
    const failing = new Map();
    const textNodes = await color.scanText((element, node, found) => {
      if (!found.fails) return;
      const fg = color.hex(found.fg);
      const bg = color.hex(found.bg);
      const key = fg + bg + labelOf(element);
      if (failing.has(key)) return;
      failing.set(key, {
        el: labelOf(element),
        text: node.textContent.trim().slice(0, SNIPPET_LENGTH),
        fg,
        bg,
        ratio: +found.ratio.toFixed(2),
        need: found.needed,
        overImage: found.image,
      });
    });
    const worstFirst = [...failing.values()].sort((first, second) => first.ratio - second.ratio);
    return { textNodes, failing: worstFirst.slice(0, MAX_FAILING_TEXT) };
  };

  const STYLE_PROPERTIES = [
    'color', 'backgroundColor', 'backgroundImage', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing',
    'textTransform', 'textAlign', 'borderRadius', 'boxShadow', 'padding', 'display',
  ];
  const LANDMARK_SELECTOR = 'h1,h2,h3,.button,button,header,footer,main section,body > section,input,textarea,select';

  const styleSummary = element => {
    const style = getComputedStyle(element);
    const summary = {};
    for (const property of STYLE_PROPERTIES) {
      const value = style[property];
      summary[property] = value.length > MAX_VALUE_LENGTH ? value.slice(0, MAX_VALUE_LENGTH) + '…' : value;
    }
    if (/^(H[1-3]|BUTTON|A)$/.test(element.tagName)) {
      summary.text = (element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, LABEL_LENGTH);
    }
    return summary;
  };

  /** Landmark elements keyed by the block they sit in, so the same element can be matched across versions. */
  const collectLandmarks = () => {
    const blocks = window.__blocks ? window.__blocks() : [];
    const counts = {};
    const landmarks = {};
    let seen = 0;
    for (const element of document.querySelectorAll(LANDMARK_SELECTOR)) {
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || element.closest('[hidden]')) continue;
      if (++seen > MAX_LANDMARKS) break;
      const block = blocks.find(candidate => candidate.el.contains(element));
      const base = (block ? block.key : 'page') + ' › ' + labelOf(element);
      counts[base] = (counts[base] || 0) + 1;
      const key = counts[base] > 1 ? `${base} (${counts[base]})` : base;
      landmarks[key] = styleSummary(element);
    }
    return landmarks;
  };

  const scrollWidth = root.scrollWidth;
  return {
    title: document.title,
    vw: viewportWidth,
    scrollW: scrollWidth,
    height: root.scrollHeight,
    offenders: scrollWidth > viewportWidth + OVERFLOW_TOLERANCE_PX ? findOffenders() : [],
    contrast: await measureContrast(),
    landmarks: collectLandmarks(),
  };
}
