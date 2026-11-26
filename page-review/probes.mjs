// Run the in-page files from probes/ and checks/. Each is one function written as an
// expression, read as text and evaluated in the page.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Source text of a file in probes/, for example `readProbe('audit-probe')`. */
export function readProbe(name) {
  return fs.readFileSync(path.join(HERE, 'probes', `${name}.js`), 'utf8');
}

/** Source text of a file in this tool's own checks/ folder. */
export function readOwnCheck(name) {
  return fs.readFileSync(path.join(HERE, 'checks', `${name}.js`), 'utf8');
}

/**
 * Run a probe in the page. A probe is `async (color) => ...`; it is called with the shared
 * colour helpers from probes/color.js.
 * @returns {Promise<any>} What the probe returns. Throws if the probe throws.
 */
export function runProbe(session, name) {
  return session.evaluate(`(async () => {
    const color = (${readProbe('color')})();
    return (${readProbe(name)})(color);
  })()`);
}

/** Run source text that is a function expression, `async () => {...}`, and return its result. */
export function runFunctionSource(session, source) {
  return session.evaluate(`(${source})()`);
}
