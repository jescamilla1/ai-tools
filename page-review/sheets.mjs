// Contact sheets: one or more images per page with every changed section side by side at
// reduced size, so a whole change can be looked at in a few reads instead of one per capture.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../core/browser.mjs';
import { navigate, setViewport, PHONE_MAX_WIDTH } from '../core/page.mjs';
import { screenshot } from '../core/capture.mjs';
import { serveFolder } from '../core/serve.mjs';
import { encodeName } from './names.mjs';

const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'template-sheet.html');

const SHEET_WIDTH = 1240;       // wide enough for one desktop pair (2 x 600) plus padding
const DESKTOP_CELL_PX = 600;    // a desktop pair takes a full row
const MOBILE_CELL_PX = 292;     // narrow pairs sit two to a row
// A sheet taller than this is cut into several, because a very tall image is shrunk
// to fit when it is read and the text on it becomes unreadable.
const MAX_SHEET_HEIGHT = 1900;
const SHEET_FILE = '_sheet.html';

const escapeHtml = text => String(text).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]));

/** The changed sections of a page's report entry that have an image to show, with their width. */
function sheetRows(entry) {
  return entry.viewports
    .filter(viewport => !viewport.missing)
    .flatMap(viewport => viewport.sections
      .filter(section => section.state !== 'unstable' && ((section.before && section.before.img) || (section.after && section.after.img)))
      .map(section => ({ width: viewport.w, section })));
}

function cellHtml(side, width) {
  const size = width < PHONE_MAX_WIDTH ? MOBILE_CELL_PX : DESKTOP_CELL_PX;
  if (side && side.img) return `<img src="${escapeHtml(side.img)}" style="width:${size}px">`;
  return `<div class="none" style="width:${size}px">${side ? 'not captured' : 'none'}</div>`;
}

function rowHtml({ width, section }) {
  const percent = section.pct === null || section.pct === undefined ? '' : `, ${section.pct}% differ`;
  const title = `${width}px · #${escapeHtml(section.key)} ${escapeHtml(section.label)} <small>${section.state}${percent} · before | after</small>`;
  return `<div class="row${width < PHONE_MAX_WIDTH ? ' m' : ''}"><div class="t">${title}</div>`
    + `<div class="p">${cellHtml(section.before, width)}${cellHtml(section.after, width)}</div></div>`;
}

/**
 * Group measured rows into sheets. Rows at the same height sit side by side and count once.
 * @param {Array<[number, number]>} rects [top, height] of each row.
 * @returns {Array<{ y: number, h: number }>}
 */
export function groupRows(rects) {
  const lines = new Map();
  for (const [y, h] of rects) lines.set(y, Math.max(lines.get(y) || 0, h));
  const groups = [];
  let current = null;
  for (const [y, h] of [...lines].sort((first, second) => first[0] - second[0])) {
    if (!current || y + h - current.y > MAX_SHEET_HEIGHT) {
      current = { y, h };
      groups.push(current);
    } else {
      current.h = y + h - current.y;
    }
  }
  return groups;
}

/**
 * Build the contact sheets for a review.
 *
 * Sheets are drawn in a fresh browser of their own. The project's `ignore` selectors and
 * `init` script are meant for the site's pages, and must not run on a sheet.
 *
 * @param {string} outDir Folder holding the report's `img/` folder. Sheets are written to `<outDir>/sheets/`.
 * @param {Array<object>} pages Page entries of the review data.
 * @returns {Promise<Record<string, string[]>>} For each page path with changes, its sheet files relative to `outDir`.
 */
export async function buildSheets(outDir, pages) {
  const wanted = pages.map(entry => ({ entry, rows: sheetRows(entry) })).filter(item => item.rows.length);
  if (!wanted.length) return {};

  fs.rmSync(path.join(outDir, 'sheets'), { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'sheets'), { recursive: true });
  const server = await serveFolder(outDir);
  const session = await openBrowser({ width: SHEET_WIDTH });
  const sheetFile = path.join(outDir, SHEET_FILE);
  try {
    await setViewport(session, { width: SHEET_WIDTH, phoneUserAgent: false });
    const listed = {};
    const template = fs.readFileSync(TEMPLATE, 'utf8');
    for (const { entry, rows } of wanted) {
      fs.writeFileSync(sheetFile, template.replace('<!--ROWS-->', () => rows.map(rowHtml).join('')));
      await navigate(session, `${server.url}/${SHEET_FILE}`);
      listed[entry.path] = await captureSheets(session, outDir, entry.path);
    }
    return listed;
  } finally {
    await session.close();
    server.close();
    fs.rmSync(sheetFile, { force: true });
  }
}

async function captureSheets(session, outDir, page) {
  const rects = JSON.parse(await session.evaluate(`JSON.stringify([...document.querySelectorAll('.row')].map(row => {
    const box = row.getBoundingClientRect();
    return [Math.round(box.top + scrollY), Math.round(box.height)];
  }))`));
  const files = [];
  for (const [index, group] of groupRows(rects).entries()) {
    const name = `sheets/${encodeName(page)}-${index + 1}.jpg`;
    const image = await screenshot(session, { y: group.y, width: SHEET_WIDTH, height: group.h }, 'jpeg');
    fs.writeFileSync(path.join(outDir, name), image);
    files.push(name);
  }
  return files;
}
