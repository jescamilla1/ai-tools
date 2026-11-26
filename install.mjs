#!/usr/bin/env node
// Installs the tools in this repo for Claude Code on this machine:
//   - links every tool folder that has a SKILL.md into ~/.claude/skills
//   - copies agent definitions from <tool>/agents into ~/.claude/agents
//   - adds page-review's Stop and Notification hooks to ~/.claude/settings.json
// Safe to run again. Flags: --no-hooks (skip the hooks), --route-hook (also add model-router's prompt hook), --uninstall.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const claude = path.join(os.homedir(), '.claude');
const settingsFile = path.join(claude, 'settings.json');
const has = f => process.argv.includes(f);
const uninstall = has('--uninstall');
const MARK = 'installed-by: ai-tools';
// Hook scripts this repo has shipped, under their current and earlier folder names, so a
// reinstall after a rename replaces the old entries instead of leaving them pointing nowhere.
const OUR_HOOKS = /(page-review|site-check)[\\/]hook\.mjs|(model-router|delegate)[\\/]route-hook\.mjs/;
// Skill links from before the tools were renamed.
const FORMER_SKILL_NAMES = ['site-check', 'walkthrough', 'delegate', 'repro'];
const tools = fs.readdirSync(here, { withFileTypes: true }).filter(e => e.isDirectory() && fs.existsSync(path.join(here, e.name, 'SKILL.md'))).map(e => e.name);

// Skills
fs.mkdirSync(path.join(claude, 'skills'), { recursive: true });
for (const former of FORMER_SKILL_NAMES) {
  const link = path.join(claude, 'skills', former);
  let stat = null; try { stat = fs.lstatSync(link); } catch { }
  // Only a link whose target is gone is ours to remove: it pointed at a folder this repo renamed.
  if (stat && stat.isSymbolicLink() && !fs.existsSync(link)) {
    fs.unlinkSync(link);
    console.log(`Removed old skill link: ${former}`);
  }
}
for (const tool of tools) {
  const src = path.join(here, tool), link = path.join(claude, 'skills', tool);
  let st = null; try { st = fs.lstatSync(link); } catch { }
  const ours = st && (() => { try { return path.resolve(fs.realpathSync(link)) === path.resolve(src); } catch { return false; } })();
  // A link to somewhere else is someone else's: another clone, or the user's own skill of the same name.
  if (st && !ours) { console.log(`Skipped skill "${tool}": ${link} already exists and does not point at this repo.`); continue; }
  if (uninstall) { if (st) { fs.unlinkSync(link); console.log(`Removed skill link: ${tool}`); } continue; }
  if (!st) { fs.symlinkSync(src, link, process.platform === 'win32' ? 'junction' : 'dir'); console.log(`Linked skill: ${tool}`); }
}

// Agents (copied, because file links need extra rights on Windows). Only files this installer wrote are replaced or removed.
fs.mkdirSync(path.join(claude, 'agents'), { recursive: true });
for (const tool of tools) {
  const dir = path.join(here, tool, 'agents'); if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.md'))) {
    const dest = path.join(claude, 'agents', f); const existing = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
    if (existing !== null && !existing.includes(MARK)) { console.log(`Skipped agent "${f}": you already have one with that name.`); continue; }
    if (uninstall) { if (existing !== null) { fs.unlinkSync(dest); console.log(`Removed agent: ${f}`); } continue; }
    const body = fs.readFileSync(path.join(dir, f), 'utf8'); if (body !== existing) { fs.writeFileSync(dest, body); console.log(`Installed agent: ${f}`); }
  }
}

// Hooks
if (!has('--no-hooks')) {
  let settings = {};
  if (fs.existsSync(settingsFile)) {
    try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { console.error(`${settingsFile} is not valid JSON. Fix it first; hooks were not changed.`); process.exit(1); }
    // Keep the first backup: it is the user's settings from before any install.
    if (!fs.existsSync(settingsFile + '.before-ai-tools')) fs.copyFileSync(settingsFile, settingsFile + '.before-ai-tools');
  }
  const before = JSON.stringify(settings);
  settings.hooks = settings.hooks || {};
  const p = f => path.join(here, f).replace(/\\/g, '/');
  const wanted = [['Stop', 'page-review/hook.mjs', ['stop']], ['Notification', 'page-review/hook.mjs', ['notify']]];
  if (has('--route-hook')) wanted.push(['UserPromptSubmit', 'model-router/route-hook.mjs', []]);
  const mine = e => (e.hooks || []).some(h => [h.command, ...(h.args || [])].some(s => typeof s === 'string' && OUR_HOOKS.test(s)));
  for (const event of ['Stop', 'Notification', 'UserPromptSubmit']) {
    const list = (settings.hooks[event] || []).filter(e => !mine(e));
    if (!uninstall) for (const [ev, file, extra] of wanted) if (ev === event && fs.existsSync(path.join(here, file))) list.push({ hooks: [{ type: 'command', command: 'node', args: [p(file), ...extra], timeout: 20 }] });
    if (list.length) settings.hooks[event] = list; else delete settings.hooks[event];
  }
  if (JSON.stringify(settings) !== before) { fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n'); console.log(`${uninstall ? 'Removed hooks from' : 'Updated hooks in'} ${settingsFile} (your original settings are saved beside it as settings.json.before-ai-tools).`); }
}
console.log(uninstall ? 'Done.' : 'Done. Restart Claude Code so new skills, agents and hooks load.');
