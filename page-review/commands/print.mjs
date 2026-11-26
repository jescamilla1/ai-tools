// What each command says when it finishes. Kept apart from the commands so they can be
// used without printing anything.
import path from 'node:path';

/** A path as the person running the command would type it: relative to the current folder, forward slashes. */
export function relativePath(file) {
  return path.relative(process.cwd(), file).split(path.sep).join('/');
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const unique = list => [...new Set(list)];

function reviewLine(entry, sheets) {
  const loaded = entry.viewports.filter(viewport => !viewport.missing);
  const missing = entry.viewports.find(viewport => viewport.missing);
  if (missing) return [`  ${entry.path}  DID NOT LOAD (${missing.status || missing.error})`];

  const sectionKeys = state => unique(loaded.flatMap(viewport => viewport.sections.filter(section => state(section.state)).map(section => section.key)));
  const changed = sectionKeys(state => state !== 'unstable');
  const unstable = sectionKeys(state => state === 'unstable');
  const fresh = loaded.flatMap(viewport => viewport.problems.filter(problem => problem.isNew));
  const warned = unique(loaded.flatMap(viewport => viewport.warnings || []));
  if (!changed.length && !fresh.length && !entry.isNew && !unstable.length && !warned.length) return [];

  let verdict = 'looks the same';
  if (changed.length) verdict = `differs: ${changed.join(', ')}`;
  else if (warned.length) verdict = `WARNING: ${warned.join(' ')}`;
  const lines = [
    `  ${entry.path}  ${entry.isNew ? 'no earlier version; ' : ''}${verdict}`
    + (unstable.length ? `  (ignored, differs on every load: ${unstable.join(', ')})` : '')
    + ((sheets[entry.path] || []).length ? `  sheets: ${sheets[entry.path].join(' ')}` : ''),
  ];
  const distinct = new Map(fresh.map(problem => [problem.kind + problem.text, problem]));
  for (const problem of distinct.values()) lines.push(`    NEW ${problem.kind}: ${problem.text}`);
  return lines;
}

/** Print the outcome of `review`: one line per page that needs attention, then where to look. */
export function printReview(result, log) {
  if (result.nothing) {
    log(`Nothing to review: no page, style or script differs from ${result.description}.`);
    return;
  }
  const { data, sheets, outDir } = result;
  for (const entry of data.pages) reviewLine(entry, sheets).forEach(line => log(line));

  const quiet = data.pages.filter(entry => !entry.isNew && entry.viewports.every(viewport => !viewport.missing
    && !viewport.sections.length && !viewport.warnings.length && !viewport.problems.some(problem => problem.isNew))).length;
  if (quiet) log(`  ${plural(quiet, 'page')} look the same and have no new problems.`);

  const where = `Sheets and report in ${relativePath(outDir)}/`;
  const accept = result.usesBaseline ? '. Run "snapshot" to accept this as the new baseline.' : '';
  const headline = data.newProblems ? plural(data.newProblems, 'new problem') : 'No new problems';
  log(`${headline}. ${Math.round(data.seconds)}s. ${where}${accept}`);
}

/** Print the outcome of `snapshot`. */
export function printSnapshot(result, log) {
  for (const failure of result.failed) log(`  ${failure.page} not saved: ${failure.reason}`);
  for (const warning of unique(result.warnings.map(item => `  WARNING ${item.page} at ${item.width}px: ${item.text}`))) log(warning);
  const source = result.remote ? result.origin : 'the working folder';
  log(`Baseline saved: ${plural(result.pages.length, 'page')} at ${result.widths.join(' and ')} wide (${result.captures} captures) from ${source}.`);
}

/** Print the outcome of `audit`: one line per issue, then the totals. */
export function printAudit(result, log) {
  for (const issue of result.issues) {
    const count = issue.count > 1 ? ` (${issue.count})` : '';
    const widths = issue.viewports.length < 3 ? ` @${issue.viewports.join(',')}` : '';
    const example = issue.where[0] ? `  e.g. ${issue.where[0]}` : '';
    log(`  ${issue.severity.toUpperCase().padEnd(6)} ${issue.title}${count}${widths}${example}`);
  }
  const total = severity => result.issues.filter(issue => issue.severity === severity).length;
  log(`${result.page}: ${total('high')} high, ${total('medium')} medium, ${total('low')} low. ${Math.round(result.seconds)}s. Captures and report in ${relativePath(result.outDir)}/`);
}

/** Print the outcome of `shots`: one line per image. */
export function printShots(result, log) {
  for (const text of result.warnings) log(`  WARNING ${text}`);
  for (const shot of result.files) log(`${relativePath(shot.file)}  (${shot.width}px, ${shot.height}px tall: ${shot.label})`);
  log(`${plural(result.files.length, 'image')} of ${result.page}.`);
}
