#!/usr/bin/env node
// Links this folder into ~/.claude/skills and adds the Stop and Notification hooks to ~/.claude/settings.json.
// Safe to run again: it updates paths in place. Pass --no-hooks to link the skill only, --uninstall to remove both.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const claude = path.join(os.homedir(), '.claude');
const link = path.join(claude, 'skills', 'site-check');
const settingsFile = path.join(claude, 'settings.json');
const hook = path.join(here, 'hook.mjs').replace(/\\/g, '/');
const uninstall = process.argv.includes('--uninstall'), noHooks = process.argv.includes('--no-hooks');
const ours = entry => (entry.hooks || []).some(h => [h.command, ...(h.args || [])].some(s => typeof s === 'string' && /site-check[\\/]hook\.mjs/.test(s)));

// Skill link
fs.mkdirSync(path.dirname(link), { recursive: true });
let existing = null; try { existing = fs.lstatSync(link); } catch { }
if (existing && path.resolve(fs.realpathSync(link)) !== path.resolve(here)) {
  if (!existing.isSymbolicLink()) { console.error(`${link} already exists and is not a link to this folder. Move it away and run this again.`); process.exit(1); }
  fs.unlinkSync(link); existing = null;
}
if (uninstall && existing) { fs.unlinkSync(link); console.log('Removed skill link.'); }
if (!uninstall && !existing) { fs.symlinkSync(here, link, process.platform === 'win32' ? 'junction' : 'dir'); console.log(`Linked skill: ${link}`); }

// Hooks
if (!noHooks) {
  let settings = {};
  if (fs.existsSync(settingsFile)) {
    try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { console.error(`${settingsFile} is not valid JSON. Fix it first; nothing was changed.`); process.exit(1); }
    fs.copyFileSync(settingsFile, settingsFile + '.before-site-check');
  }
  settings.hooks = settings.hooks || {};
  for (const [event, arg] of [['Stop', 'stop'], ['Notification', 'notify']]) {
    const list = (settings.hooks[event] || []).filter(e => !ours(e));
    if (!uninstall) list.push({ hooks: [{ type: 'command', command: 'node', args: [hook, arg], timeout: 20 }] });
    if (list.length) settings.hooks[event] = list; else delete settings.hooks[event];
  }
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');
  console.log(uninstall ? 'Removed hooks.' : `Hooks added to ${settingsFile} (previous version saved beside it). Restart Claude Code or open /hooks once to load them.`);
}
