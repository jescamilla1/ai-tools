// Git facts a review needs: which commit to compare with, what changed since, and the
// site as it was at that commit. Git is run directly, never through a shell, so a ref
// cannot be read as shell syntax.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { toPagePath } from '../core/project.mjs';

const OUTPUT_LIMIT_BYTES = 64 * 1024 * 1024;
const PAGE_FILE = /\.html?$/i;
// A change to one of these can alter every page, so every page is checked.
const SHARED_FILE = /\.(css|js|mjs|svg|png|jpe?g|webp|avif|woff2?)$/i;

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: OUTPUT_LIMIT_BYTES,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function gitSucceeds(root, args) {
  try {
    git(root, args);
    return true;
  } catch {
    return false;
  }
}

/**
 * Check that a ref names a commit, and describe it. A ref starting with "-" is refused,
 * because git would read it as an option.
 * @returns {{ ref: string, description: string }} e.g. `origin/main (7738208 Merge ...)`.
 */
export function describeRef(root, ref) {
  if (ref.startsWith('-')) throw new Error(`Not a usable git ref: ${ref}`);
  if (!gitSucceeds(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) {
    throw new Error(`Git does not know the ref "${ref}".`);
  }
  const summary = git(root, ['log', '-1', '--format=%h %s', `${ref}^{commit}`]).trim();
  return { ref, description: `${ref} (${summary})` };
}

/**
 * The ref a review compares with when none is given: HEAD when there are uncommitted
 * changes, the upstream branch when commits are unpushed, otherwise the previous commit.
 */
export function defaultBase(root) {
  if (git(root, ['status', '--porcelain']).trim() !== '') return 'HEAD';
  let unpushed = 0;
  try { unpushed = Number(git(root, ['rev-list', '--count', '@{u}..HEAD'])); } catch { /* no upstream */ }
  return unpushed ? '@{u}' : 'HEAD~1';
}

/** Split git's NUL-separated output into names. */
const splitNames = output => output.split('\0').filter(Boolean);

/**
 * Files that differ from `ref` in the working folder, plus files git does not track yet.
 * Paths are relative to `root` and use forward slashes. `--relative` matters when the
 * project is a subfolder of the repository: without it git reports paths from the top.
 * @returns {string[]}
 */
export function changedFiles(root, ref) {
  const changed = splitNames(git(root, ['diff', '--name-only', '--relative', '-z', ref, '--']));
  const untracked = splitNames(git(root, ['ls-files', '-o', '--exclude-standard', '-z']));
  return [...new Set([...changed, ...untracked])];
}

/**
 * Decide which pages a set of changed files affects.
 *
 * @param {string[]} files Changed files, relative to the project root.
 * @param {{ siteDir: string, root: string, allPages: string[], exists: (file: string) => boolean }} site
 *   `exists` says whether a file under the site folder is still there (a deleted page is not reviewed).
 * @returns {{ direct: string[], shared: boolean, pages: string[] }}
 *   `direct`: pages whose own HTML changed. `shared`: a stylesheet, script or image changed.
 *   `pages`: what to review.
 */
export function pagesForChanges(files, { siteDir, root, allPages, exists }) {
  const siteRel = path.relative(root, siteDir).split(path.sep).join('/');
  const inSite = files
    .filter(file => !siteRel || file.startsWith(siteRel + '/'))
    .map(file => (siteRel ? file.slice(siteRel.length + 1) : file));

  const direct = inSite
    .filter(file => PAGE_FILE.test(file) && exists(file))
    .map(toPagePath)
    .filter(page => !page.startsWith('/.'));
  const shared = inSite.some(file => SHARED_FILE.test(file));
  const known = direct.filter(page => allPages.includes(page));
  const pages = shared
    ? [...new Set([...known, ...allPages])]
    : direct.filter(page => allPages.includes(page) || allPages.length <= 1);
  return { direct, shared, pages };
}

/**
 * Extract the site folder as it was at `ref` into a new temporary folder.
 * Runs `git archive` and `tar` directly and pipes one into the other.
 *
 * @param {string} root Project folder, inside the repository.
 * @param {string} ref
 * @param {string} siteDir Absolute path of the site folder in the working tree.
 * @returns {Promise<string>} The temporary folder. The caller removes it.
 */
export async function extractSite(root, ref, siteDir) {
  const prefix = git(root, ['rev-parse', '--show-prefix']).trim();
  const siteRel = path.relative(root, siteDir).split(path.sep).join('/');
  if (siteRel.startsWith('..')) throw new Error('The site folder is outside the project folder, so git cannot supply an earlier version of it.');
  const treePath = path.posix.join(prefix, siteRel).replace(/\/$/, '');
  const treeish = !treePath || treePath === '.' ? `${ref}^{tree}` : `${ref}:${treePath}`;

  if (!gitSucceeds(root, ['cat-file', '-e', treeish])) {
    throw new Error(`The site folder "${treePath}" is not in ${ref}. If it is build output that git ignores, set "before" in the config to a snapshot or a URL.`);
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'site-before-'));
  try {
    await pipeArchive(root, treeish, folder);
  } catch (error) {
    fs.rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return folder;
}

/** `git archive <treeish> | tar -x`, with tar working in `folder` so no path is passed to it. */
function pipeArchive(root, treeish, folder) {
  return new Promise((resolve, reject) => {
    const archive = spawn('git', ['archive', '--format=tar', treeish], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    const extract = spawn('tar', ['-x'], { cwd: folder, stdio: ['pipe', 'ignore', 'pipe'] });
    let errors = '';
    let pending = 2;
    let failed = false;
    const finish = (name, code) => {
      if (failed) return;
      if (code !== 0) {
        failed = true;
        reject(new Error(`${name} failed (${code}): ${errors.trim().split('\n')[0]}`));
      } else if (--pending === 0) {
        resolve();
      }
    };
    for (const child of [archive, extract]) child.stderr.on('data', chunk => { errors += chunk; });
    archive.on('error', error => finish('git archive', error.message));
    extract.on('error', error => finish('tar', error.message));
    // tar can exit early and close its input; the failure is reported by its exit code.
    extract.stdin.on('error', () => {});
    archive.stdout.pipe(extract.stdin);
    archive.on('close', code => finish('git archive', code));
    extract.on('close', code => finish('tar', code));
  });
}
