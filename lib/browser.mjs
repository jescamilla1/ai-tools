// Launch headless Chrome and talk to one page over the DevTools Protocol.
// Node 22+ has a global WebSocket, so no browser-automation package is needed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const CHROME_LOCATIONS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

/**
 * Error codes for failures that belong to the page being worked on, not to the browser.
 * A caller checking many pages can count these against the page and carry on; any other
 * error (the browser died, a command timed out) should end the run.
 */
export const PAGE_SCRIPT_FAILED = 'PAGE_SCRIPT_FAILED';
export const NAVIGATION_FAILED = 'NAVIGATION_FAILED';

/** An Error carrying one of the codes above in `error.code`. */
export function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const STARTUP_TIMEOUT_MS = 12_000;
const COMMAND_TIMEOUT_MS = 180_000;

/** Path to Chrome or Edge, or null. CHROME_PATH overrides the search. */
export function findChrome() {
  const candidates = [process.env.CHROME_PATH, ...CHROME_LOCATIONS];
  return candidates.find(p => p && fs.existsSync(p)) || null;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Start headless Chrome with a throwaway profile and connect to its first page.
 *
 * @param {{ width?: number, height?: number, args?: string[] }} options
 * @returns {Promise<Session>}
 *
 * @typedef {object} Session
 * @property {(method: string, params?: object) => Promise<any>} send
 *   Send a protocol command. Rejects if Chrome reports an error, dies, or does not answer.
 * @property {(expression: string) => Promise<any>} evaluate
 *   Run JavaScript in the page and return its value (promises are awaited).
 *   Throws if the script throws.
 * @property {(listener: (event: {method: string, params: any}) => void) => () => void} on
 *   Subscribe to protocol events. Returns a function that unsubscribes.
 * @property {() => Promise<void>} close
 *   Quit Chrome and delete the profile folder.
 */
export async function openBrowser({ width = 1280, height = 800, args = [] } = {}) {
  const chromePath = findChrome();
  if (!chromePath) throw new Error('Chrome or Edge not found. Set CHROME_PATH to its location.');

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tools-chrome-'));
  const chrome = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    // Port 0 lets Chrome pick a free port, so several runs can overlap.
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    ...args,
    'about:blank',
  ], { stdio: 'ignore' });

  const removeProfile = () => {
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold a file; the OS clears temp later */ }
  };

  let socket;
  try {
    const port = await readDebugPort(profile, chrome);
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    // /json/version gives the browser target, which cannot take screenshots. The page target can.
    const page = targets.find(t => t.type === 'page');
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error('Could not connect to Chrome.'));
    });
  } catch (error) {
    chrome.kill();
    removeProfile();
    throw error;
  }

  let nextId = 0;
  let closed = false;
  const pending = new Map();   // command id -> { resolve, reject, timer }
  const listeners = new Set();

  const failAll = reason => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
    pending.clear();
  };

  socket.onmessage = message => {
    const data = JSON.parse(message.data);
    if (data.id === undefined) {
      for (const listener of listeners) listener(data);
      return;
    }
    const waiting = pending.get(data.id);
    if (!waiting) return;
    pending.delete(data.id);
    clearTimeout(waiting.timer);
    if (data.error) waiting.reject(new Error(`${waiting.method}: ${data.error.message}`));
    else waiting.resolve(data.result);
  };
  socket.onclose = () => { if (!closed) failAll('The browser connection closed.'); };
  // If this process ends without calling close(), do not leave Chrome running.
  const killOnExit = () => { try { chrome.kill(); } catch { /* already gone */ } };
  process.once('exit', killOnExit);
  chrome.on('exit', () => { if (!closed) failAll('The browser closed unexpectedly.'); });

  function send(method, params = {}) {
    if (closed) return Promise.reject(new Error('The browser session is closed.'));
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`The browser did not answer ${method} within ${COMMAND_TIMEOUT_MS / 1000} seconds.`));
      }, COMMAND_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer, method });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (reply.exceptionDetails) {
      const detail = reply.exceptionDetails.exception?.description || reply.exceptionDetails.text;
      throw failure(PAGE_SCRIPT_FAILED, 'Page script failed: ' + String(detail).split(/\r?\n/)[0]);
    }
    return reply.result?.value;
  }

  function on(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  async function close() {
    if (closed) return;
    closed = true;
    failAll('The browser session was closed.');
    try { socket.close(); } catch { /* already closed */ }
    chrome.kill();
    process.removeListener('exit', killOnExit);
    // Chrome releases its profile files a moment after it exits.
    await sleep(250);
    removeProfile();
  }

  await send('Page.enable');
  await send('Runtime.enable');
  // An alert() or confirm() from the page would block every later command until answered.
  on(event => {
    if (event.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
  });
  return { send, evaluate, on, close };
}

/** Chrome writes the port it chose to this file once it is listening. */
async function readDebugPort(profile, chrome) {
  const portFile = path.join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let exited = false;
  chrome.once('exit', () => { exited = true; });
  while (Date.now() < deadline && !exited) {
    try {
      const port = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim();
      if (port) return port;
    } catch { /* not written yet */ }
    await sleep(150);
  }
  throw new Error(exited ? 'Chrome exited while starting.' : 'Chrome did not start in time.');
}
