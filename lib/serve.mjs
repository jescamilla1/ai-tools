// A minimal local web server, for serving a folder of site files or a tool's own pages.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

export function contentType(file) {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

/**
 * Start a server on a free local port.
 * @param {(req: http.IncomingMessage, res: http.ServerResponse) => void} handler
 * @returns {Promise<{ url: string, close: () => void }>}
 */
export function listen(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    // 127.0.0.1 only: the server is for this machine's browser, never the network.
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => server.close(),
      });
    });
  });
}

/**
 * Serve a folder the way a plain static host would: `/dir/` returns `dir/index.html`,
 * and a missing path returns 404 with the folder's `404.html` if it has one.
 *
 * @param {string} root Folder to serve.
 * @returns {Promise<{ url: string, close: () => void }>}
 */
export function serveFolder(root) {
  const base = path.resolve(root);
  return listen((req, res) => {
    const file = resolveRequest(base, req.url);
    if (file === 'redirect') {
      res.writeHead(301, { Location: new URL(req.url, 'http://x').pathname + '/' });
      res.end();
      return;
    }
    if (!file) {
      const notFound = path.join(base, '404.html');
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.existsSync(notFound) ? fs.readFileSync(notFound) : 'Not found');
      return;
    }
    // no-store, so an edited file is never served from the browser's cache mid-run.
    res.writeHead(200, { 'Content-Type': contentType(file), 'Cache-Control': 'no-store' });
    const stream = fs.createReadStream(file);
    // A file locked or removed mid-read must end this response, not crash the run.
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });
}

/** Map a request URL to a file inside `base`, or null. Returns 'redirect' for a folder without a trailing slash. */
function resolveRequest(base, requestUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(requestUrl, 'http://x').pathname);
  } catch {
    return null;
  }
  // A backslash (sent as %5C) is a path separator on Windows and would slip past the checks below.
  if (pathname.includes('\\')) return null;
  // Dot-files and dot-folders (.git, .env, .claude) are never served.
  if (pathname.split('/').some(segment => segment.startsWith('.'))) return null;

  let file = path.join(base, pathname);
  const inside = file === base || file.startsWith(base + path.sep);
  if (!inside) return null;
  // Many hosts serve /about from about.html. Do the same, so such links work locally.
  if (!fs.existsSync(file) && !pathname.endsWith('/') && fs.existsSync(file + '.html')) file += '.html';
  if (!fs.existsSync(file)) return null;

  if (!fs.statSync(file).isDirectory()) return file;
  if (!pathname.endsWith('/')) return 'redirect';
  const index = path.join(file, 'index.html');
  return fs.existsSync(index) ? index : null;
}
