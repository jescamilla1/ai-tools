#!/usr/bin/env node
// Claude Code hook. Does nothing in projects without a page-review config.
//
//   node hook.mjs stop     Stop hook. If UI files changed since the last check, tells Claude to run the
//                          review before finishing. Otherwise shows a desktop notification that Claude is done.
//   node hook.mjs notify   Notification hook. Shows a desktop notification that Claude needs you.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig, uiFingerprint, readStamp, writeStamp } from '../core/project.mjs';

const NOTIFICATION_MAX_LENGTH = 180;
const BALLOON_MS = 8000;           // how long the Windows balloon stays up
const BALLOON_HOLD_SECONDS = 9;    // the PowerShell process must outlive the balloon or it vanishes
const EXIT_OK = 0;
const EXIT_TELL_CLAUDE = 2;        // exit 2 sends stderr to Claude and keeps it working

const kind = process.argv[2];

function readInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

/** Show a desktop notification. Quote characters are removed because the text goes into a script. */
function notify(title, message) {
  const clean = text => String(text || '').replace(/['"`$\r\n]/g, ' ').slice(0, NOTIFICATION_MAX_LENGTH);
  const safeTitle = clean(title);
  const safeMessage = clean(message);
  let command;
  let args;
  if (process.platform === 'win32') {
    const script = `Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(${BALLOON_MS}, '${safeTitle}', '${safeMessage}', 'Info'); Start-Sleep -Seconds ${BALLOON_HOLD_SECONDS}; $n.Dispose()`;
    command = 'powershell.exe';
    args = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script];
  } else if (process.platform === 'darwin') {
    command = 'osascript';
    args = ['-e', `display notification "${safeMessage}" with title "${safeTitle}"`];
  } else {
    command = 'notify-send';
    args = [safeTitle, safeMessage];
  }
  try {
    spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch { /* no notification tool: the hook still does its job */ }
}

function loadConfigQuietly(folder) {
  try {
    return loadConfig(folder);
  } catch {
    return null;
  }
}

function instructionsFor(config) {
  const checkScript = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check.mjs').replace(/\\/g, '/');
  const remote = Boolean(config.target.url);
  const waitNote = remote ? '; --wait holds until the rebuilt site is live, so run it in the background' : '';
  return [
    `UI files in ${config.name} changed since the last visual check. Before finishing, use the page-review skill:`,
    `1. Run: node "${checkScript}" review${remote ? ' --wait' : ''}   (from ${config.root.replace(/\\/g, '/')}${waitNote})`,
    '2. Read the contact sheets it lists and judge whether the change looks right.',
    '3. Tell the user: new problems first, then what you saw, then what was not checked. Publish the report only if something needs their eyes.',
    `If the files changed are not user-facing (tooling, docs), run: node "${checkScript}" skip   and say so in one line.`,
  ].join('\n');
}

function onStop(input, config) {
  // Claude is already continuing because of this hook: let it finish, and tell the user.
  if (input.stop_hook_active) {
    notify(`Claude finished: ${config.name}`, 'The visual check has been handled. Results are in the conversation.');
    return EXIT_OK;
  }
  const now = uiFingerprint(config);
  const last = readStamp(config);
  if (!now || now === last) {
    notify(`Claude finished: ${config.name}`, 'No UI files changed since the last visual check.');
    return EXIT_OK;
  }
  // First run in a project: record the current state instead of reviewing work that predates the hook.
  if (last === null) {
    writeStamp(config, 'initial');
    return EXIT_OK;
  }
  process.stderr.write(instructionsFor(config));
  return EXIT_TELL_CLAUDE;
}

function main() {
  const input = readInput();
  const config = loadConfigQuietly(input.cwd || process.cwd());
  if (!config) return EXIT_OK;
  if (kind === 'notify') {
    notify(`Claude needs you: ${config.name}`, input.message || 'Waiting for your input.');
    return EXIT_OK;
  }
  if (kind === 'stop') return onStop(input, config);
  return EXIT_OK;
}

process.exit(main());
