// File names for captures and baselines. Two different pages must never share a name,
// and the name must be safe in a URL because report pages load images by it.

/**
 * Encode text as a file-name fragment that cannot collide with another input's.
 * Lower-case letters, digits and "-" stay as they are. Everything else, including capitals
 * (a case-insensitive disk would merge "/About" with "/about") and ".", becomes "~" and the
 * byte's two hex digits. "~" is itself escaped, so the encoding can be read back unambiguously.
 *
 * `/a-b` -> `~2fa-b`, `/a/b` -> `~2fa~2fb`, `/about.html` -> `~2fabout~2ehtml`.
 *
 * @param {string} text
 * @returns {string}
 */
export function encodeName(text) {
  let encoded = '';
  for (const byte of Buffer.from(String(text), 'utf8')) {
    const char = String.fromCharCode(byte);
    encoded += /[a-z0-9-]/.test(char) ? char : '~' + byte.toString(16).padStart(2, '0');
  }
  return encoded;
}

/**
 * Name of one capture: `<page>.<width>.<section>`. "." never appears inside an encoded part,
 * so the three parts cannot run into each other.
 */
export function captureName(page, width, key) {
  return `${encodeName(page)}.${width}.${encodeName(key)}`;
}
