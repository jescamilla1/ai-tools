// Output folders and report pages.
import fs from 'node:fs';
import path from 'node:path';

// Written into every folder these tools create, so they only ever clear their own output.
const MARKER = '.ai-tools-output';

/**
 * Create an empty output folder, or empty one this tool made earlier.
 *
 * Refuses to touch a folder that has files in it and no marker, the current folder,
 * and any folder that holds one of the `inputs`. Without these checks a mistyped
 * `--out` would delete the caller's own files.
 *
 * @param {string} dir
 * @param {string[]} inputs Files or folders the run reads from.
 * @returns {string} The absolute folder path.
 */
export function prepareOutDir(dir, inputs = []) {
  const out = path.resolve(dir);
  const holds = other => {
    const relative = path.relative(out, path.resolve(other));
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  };
  if (holds(process.cwd())) throw new Error(`Refusing to use ${out} for output: it is, or contains, the current folder.`);
  const clash = inputs.find(holds);
  if (clash) throw new Error(`Refusing to use ${out} for output: it contains the input ${clash}.`);

  if (fs.existsSync(out)) {
    const entries = fs.readdirSync(out);
    if (entries.length && !entries.includes(MARKER)) {
      throw new Error(`Refusing to clear ${out}: it has files in it that this tool did not create. Delete it yourself or choose another folder.`);
    }
    for (const entry of entries) fs.rmSync(path.join(out, entry), { recursive: true, force: true });
  }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, MARKER), 'Created by ai-tools. Safe to delete.\n');
  return out;
}

/**
 * Fill a report template. The template carries the literal `/*DATA*\/null`, which is
 * replaced with the data as JSON, and a `<title>` that can be overridden.
 *
 * Replacements are done with functions, not strings: a string replacement would expand
 * `$&` or `$'` if they appeared in the data. `<` is escaped so a `</script>` inside the
 * data cannot end the page's script block.
 */
export function fillTemplate(templateFile, data, { title } = {}) {
  let html = fs.readFileSync(templateFile, 'utf8');
  if (title) {
    const safe = String(title).replace(/[&<>]/g, '');
    html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${safe}</title>`);
  }
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return html.replace('/*DATA*/null', () => json);
}

/**
 * Files under a folder whose names match, as paths relative to it with forward slashes.
 * Used to list what has to be published alongside a report page.
 */
export function listFiles(dir, pattern) {
  const found = [];
  const walk = (folder, prefix) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(folder, entry.name), relative);
      else if (pattern.test(entry.name)) found.push(relative);
    }
  };
  walk(dir, '');
  return found.sort();
}

/**
 * Like `prepareOutDir`, but keeps what is already there. For a folder that several runs
 * add to, such as one that holds a "before" run and later an "after" run.
 * The same refusals apply.
 */
export function ensureOutDir(dir, inputs = []) {
  const out = path.resolve(dir);
  const holds = other => {
    const relative = path.relative(out, path.resolve(other));
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  };
  if (holds(process.cwd())) throw new Error(`Refusing to use ${out} for output: it is, or contains, the current folder.`);
  const clash = inputs.find(holds);
  if (clash) throw new Error(`Refusing to use ${out} for output: it contains the input ${clash}.`);
  if (fs.existsSync(out)) {
    const entries = fs.readdirSync(out);
    if (entries.length && !entries.includes(MARKER)) {
      throw new Error(`Refusing to write into ${out}: it has files in it that this tool did not create. Choose another folder.`);
    }
  }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, MARKER), 'Created by ai-tools. Safe to delete.\n');
  return out;
}
