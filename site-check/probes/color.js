() => {
  // Colour and text-contrast helpers shared by the review probe and the audit probe.
  // Evaluated in the page, and handed to each probe as its `color` argument.

  const NORMAL_TEXT_RATIO = 4.5;     // WCAG AA for body text
  const LARGE_TEXT_RATIO = 3;        // WCAG AA for large text
  const LARGE_TEXT_PX = 24;          // large text is 18pt (24px) or more...
  const LARGE_BOLD_TEXT_PX = 18.66;  // ...or 14pt (18.66px) or more when bold
  const BOLD_WEIGHT = 700;
  // Text almost the same colour as its background is treated as deliberately hidden or
  // redacted, not as low contrast.
  const REDACTION_RATIO = 1.05;
  // A gradient stop that is mostly see-through says little about the colour behind the text.
  const MIN_STOP_ALPHA = 0.5;
  const TRANSITION_SETTLE_MS = 60;
  const WHITE = { r: 255, g: 255, b: 255, a: 1 };
  const NON_TEXT_TAGS = ['SCRIPT', 'STYLE', 'NOSCRIPT'];
  // Any CSS colour function. Computed styles are resolved, so none are nested.
  const COLOR_FUNCTION = /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)/g;

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const cache = new Map();
  let canvasContext = null;

  const channel = text => (text.endsWith('%') ? (parseFloat(text) / 100) * 255 : Number(text));
  const alphaOf = text => (text === undefined ? 1 : text.endsWith('%') ? parseFloat(text) / 100 : Number(text));

  /** `rgb()`, `rgba()` and `#rrggbb` strings, which is what a canvas hands back for ordinary colours. */
  function parseSimple(value) {
    const hex = value.match(/^#([0-9a-f]{6})$/i);
    if (hex) {
      const n = parseInt(hex[1], 16);
      return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 };
    }
    const rgb = value.match(/^rgba?\(([^)]+)\)$/i);
    if (!rgb) return null;
    const [r, g, b, a] = rgb[1].split(/[ ,/]+/).filter(Boolean);
    const parsed = { r: channel(r), g: channel(g), b: channel(b), a: alphaOf(a) };
    return Object.values(parsed).some(Number.isNaN) ? null : parsed;
  }

  /**
   * Let the browser interpret any CSS colour (named, hsl, oklch, color(), color-mix result).
   * Assigning to a canvas fillStyle accepts them all; reading it back gives an rgb string for
   * colours inside sRGB. Wide-gamut colours read back in their own notation, so those are
   * drawn into one pixel and the pixel is read.
   */
  function throughCanvas(value) {
    if (!canvasContext) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      canvasContext = canvas.getContext('2d', { willReadFrequently: true });
    }
    const context = canvasContext;
    // An unparseable value leaves fillStyle as it was, so two different starting points
    // that end in different colours mean the value was rejected.
    context.fillStyle = '#000000';
    context.fillStyle = value;
    const fromBlack = context.fillStyle;
    context.fillStyle = '#ffffff';
    context.fillStyle = value;
    if (fromBlack !== context.fillStyle) return null;

    const simple = parseSimple(fromBlack);
    if (simple) return simple;
    context.clearRect(0, 0, 1, 1);
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: a / 255 };
  }

  /** @returns {{ r: number, g: number, b: number, a: number } | null} null for a value that is not a colour. */
  function parse(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    if (!cache.has(text)) cache.set(text, parseSimple(text) || throughCanvas(text));
    return cache.get(text);
  }

  /** `foreground` painted over an opaque `background`. */
  function over(foreground, background) {
    const mix = key => foreground[key] * foreground.a + background[key] * (1 - foreground.a);
    return { r: mix('r'), g: mix('g'), b: mix('b'), a: 1 };
  }

  function luminance(color) {
    const linear = value => {
      const unit = value / 255;
      return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
  }

  /** WCAG contrast ratio between two opaque colours. */
  function ratio(first, second) {
    const [lighter, darker] = [luminance(first), luminance(second)].sort((x, y) => y - x);
    return (lighter + 0.05) / (darker + 0.05);
  }

  function hex(color) {
    return '#' + [color.r, color.g, color.b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  }

  function gradientStops(backgroundImage) {
    return (backgroundImage.match(COLOR_FUNCTION) || []).map(parse).filter(stop => stop && stop.a >= MIN_STOP_ALPHA);
  }

  /**
   * The opaque colour behind an element's text, found by walking up through its ancestors.
   * Behind a gradient, the stop that gives this text the worst contrast is used.
   * @returns {{ base: object, image: boolean }} `image` is true when a gradient or picture is involved,
   *   so the measured colour is only an estimate.
   */
  function backgroundBehind(element, textColor) {
    const layers = [];   // translucent colours above the first opaque one, nearest first
    let image = false;
    let stops = null;
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage.includes('gradient')) {
        const found = gradientStops(style.backgroundImage);
        if (found.length) {
          stops = found;
          image = true;
          break;
        }
      } else if (style.backgroundImage !== 'none') {
        image = true;
      }
      const fill = parse(style.backgroundColor);
      if (fill && fill.a > 0) {
        layers.push(fill);
        if (fill.a === 1) break;
      }
    }
    const flatten = start => layers.reduceRight((below, layer) => over(layer, below), start);
    const bases = (stops || [WHITE]).map(stop => flatten({ ...stop, a: 1 }));
    const contrastOf = base => ratio(over(textColor, base), base);
    bases.sort((x, y) => contrastOf(x) - contrastOf(y));
    return { base: bases[0], image };
  }

  /**
   * Contrast of an element's own text against what is behind it.
   * @returns {{ fg: object, bg: object, ratio: number, needed: number, image: boolean, fails: boolean } | null}
   *   null when the text colour cannot be read.
   */
  function measureText(element) {
    const style = getComputedStyle(element);
    const textColor = parse(style.color);
    if (!textColor) return null;
    const { base, image } = backgroundBehind(element, textColor);
    const fg = over(textColor, base);
    const contrast = ratio(fg, base);
    const size = parseFloat(style.fontSize);
    const large = size >= LARGE_TEXT_PX || (size >= LARGE_BOLD_TEXT_PX && Number(style.fontWeight) >= BOLD_WEIGHT);
    const needed = large ? LARGE_TEXT_RATIO : NORMAL_TEXT_RATIO;
    return { fg, bg: base, ratio: contrast, needed, image, fails: contrast >= REDACTION_RATIO && contrast < needed };
  }

  /**
   * Call `visit(element, textNode, measurement)` for every visible piece of text.
   * Transitions are switched off meanwhile, so a colour in the middle of fading is not measured.
   * @returns {Promise<number>} How many pieces of text were measured.
   */
  async function scanText(visit) {
    const freeze = document.createElement('style');
    freeze.textContent = '*,*::before,*::after{transition:none!important}';
    document.head.append(freeze);
    let measured = 0;
    try {
      await sleep(TRANSITION_SETTLE_MS);
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement;
        if (!node.textContent.trim() || !element || NON_TEXT_TAGS.includes(element.tagName)) continue;
        if (element.closest('[hidden],[inert],[aria-hidden=true]')) continue;
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height || style.visibility === 'hidden' || style.display === 'none') continue;
        const measurement = measureText(element);
        if (!measurement) continue;
        measured++;
        visit(element, node, measurement);
      }
    } finally {
      freeze.remove();
    }
    return measured;
  }

  return { parse, over, ratio, hex, backgroundBehind, measureText, scanText };
}
