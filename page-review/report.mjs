// The report page: data.json, plus notes written afterwards, rendered into one HTML file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fillTemplate } from '../core/output.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPORT_KINDS = ['review', 'audit'];

/** Folder holding the data, images and page of one kind of report. */
export function reportDir(config, kind) {
  return path.join(config.out, kind);
}

/** Write the data a report page is built from. */
export function writeReportData(config, kind, data) {
  const dir = reportDir(config, kind);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(data));
}

function readJson(file, what) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${what} (${file}) cannot be read: ${error.message}`);
  }
}

/**
 * The reviewer's notes (`notes.json`) as a list of findings for an audit report, in the
 * shape of the script's own findings.
 */
function notesAsIssues(notes) {
  return (notes.issues || []).map(issue => ({
    rule: 'review', count: 1, where: [], viewports: [], img: null, ...issue, source: 'review',
  }));
}

/**
 * Build `index.html` from `data.json` and `notes.json` in the report folder.
 *
 * @param {object} config
 * @param {'review' | 'audit'} kind
 * @returns {string} Path of the page written.
 * @throws If there is no data yet, or a file is not valid JSON.
 */
export function renderReport(config, kind) {
  const dir = reportDir(config, kind);
  const dataFile = path.join(dir, 'data.json');
  if (!fs.existsSync(dataFile)) throw new Error(`There is no ${kind} data yet (${dataFile}). Run "${kind}" first.`);

  const data = readJson(dataFile, `The ${kind} data`);
  const notesFile = path.join(dir, 'notes.json');
  data.notes = fs.existsSync(notesFile) ? readJson(notesFile, 'The notes file') : {};
  if (kind === 'audit') data.issues = [...notesAsIssues(data.notes), ...data.issues];

  // The page title names the project, so several reports can be told apart.
  const project = String(data.project || config.name).replace(/\s*\(.*\)\s*$/, '');
  const title = `${project} ${kind === 'audit' ? 'Audit' : 'Review'}`;
  const html = fillTemplate(path.join(HERE, `template-${kind}.html`), data, { title });
  const page = path.join(dir, 'index.html');
  fs.writeFileSync(page, html);
  return page;
}
