#!/usr/bin/env node
// Claude Code hook. Does nothing in projects without a site-check config.
//
//   node hook.mjs stop     Stop hook. If UI files changed since the last check, tells Claude to run the
//                          review before finishing. Otherwise shows a desktop notification that Claude is done.
//   node hook.mjs notify   Notification hook. Shows a desktop notification that Claude needs you.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadConfig, uiFingerprint, stampFile } from './config.mjs';

const kind = process.argv[2];
let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { }

function notify(title, message) {
  const clean = s => String(s || '').replace(/['"`$\r\n]/g, ' ').slice(0, 180);
  const t = clean(title), m = clean(message);
  let cmd, args;
  if (process.platform === 'win32') {
    const ps = `Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(8000, '${t}', '${m}', 'Info'); Start-Sleep -Seconds 9; $n.Dispose()`;
    cmd = 'powershell.exe'; args = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps];
  } else if (process.platform === 'darwin') { cmd = 'osascript'; args = ['-e', `display notification "${m}" with title "${t}"`]; }
  else { cmd = 'notify-send'; args = [t, m]; }
  try { spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { }
}

const cfg = (() => { try { return loadConfig(input.cwd || process.cwd()); } catch { return null; } })();

if (kind === 'notify') {
  if (cfg) notify(`Claude needs you: ${cfg.name}`, input.message || 'Waiting for your input.');
  process.exit(0);
}

if (kind === 'stop') {
  if (!cfg) process.exit(0);
  // Claude is already continuing because of this hook: let it finish, and tell the user.
  if (input.stop_hook_active) { notify(`Claude finished: ${cfg.name}`, 'The visual check has been handled. Results are in the conversation.'); process.exit(0); }
  const now = uiFingerprint(cfg);
  let last = null; try { last = JSON.parse(fs.readFileSync(stampFile(cfg), 'utf8')).fingerprint; } catch { }
  if (!now || now === last) { notify(`Claude finished: ${cfg.name}`, 'No UI files changed since the last visual check.'); process.exit(0); }
  // First run in a project: record the current state instead of reviewing work that predates the hook.
  if (last === null) { fs.mkdirSync(path.dirname(stampFile(cfg)), { recursive: true }); fs.writeFileSync(stampFile(cfg), JSON.stringify({ fingerprint: now, at: new Date().toISOString(), note: 'initial' })); process.exit(0); }
  const check = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check.mjs').replace(/\\/g, '/');
  const remote = !!cfg.target.url;
  process.stderr.write([
    `UI files in ${cfg.name} changed since the last visual check. Before finishing, use the site-check skill:`,
    `1. Run: node "${check}" review${remote ? ' --wait' : ''}   (from ${cfg.root.replace(/\\/g, '/')}${remote ? '; --wait holds until the rebuilt site is live, so run it in the background' : ''})`,
    `2. Read the contact sheets it lists and judge whether the change looks right.`,
    `3. Tell the user: new problems first, then what you saw, then what was not checked. Publish the report only if something needs their eyes.`,
    `If the files changed are not user-facing (tooling, docs), run: node "${check}" skip   and say so in one line.`,
  ].join('\n'));
  process.exit(2);
}
process.exit(0);
