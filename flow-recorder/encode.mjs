// Turn recorded frames and a timeline into a video file.
//
// The encoding is done by a browser, not by ffmpeg: a page replays the frames onto a
// canvas, draws the pointer, rings and caption bar over them, and records the canvas
// with MediaRecorder. That keeps the tool free of installs. MediaRecorder records in
// real time, so encoding takes as long as the video runs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../core/browser.mjs';
import { listen } from '../core/serve.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// How long to wait beyond the video's own length before giving up.
const ENCODE_GRACE_SECONDS = 60;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * @param {object} input
 * @param {string} input.framesDir  Folder of frame files named in `meta.frames`.
 * @param {object} input.meta       From `createTimeline().toMeta`.
 * @returns {Promise<{ data: Buffer, ext: 'mp4' | 'webm' }>}
 * @throws If the browser cannot record, the encoder page fails, or nothing was produced.
 */
export async function encodeVideo({ framesDir, meta }) {
  let finish;
  const posted = new Promise(resolve => { finish = resolve; });

  const server = await listen((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/encoder.html') return sendFile(res, path.join(HERE, 'encoder.html'), 'text/html; charset=utf-8');
    if (url.pathname === '/meta.json') return sendText(res, JSON.stringify(meta), 'application/json');
    if (url.pathname.startsWith('/f/')) {
      // basename: the page can only ask for files directly inside the frames folder.
      return sendFile(res, path.join(framesDir, path.basename(url.pathname)), 'image/jpeg');
    }
    if (req.method === 'POST' && (url.pathname === '/out' || url.pathname === '/fail')) {
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        sendText(res, 'ok', 'text/plain');
        const body = Buffer.concat(chunks);
        if (url.pathname === '/fail') finish({ error: body.toString() });
        else finish({ data: body, ext: url.searchParams.get('ext') === 'mp4' ? 'mp4' : 'webm' });
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  // Its own browser, so the site's init script and viewport do not apply to the encoder page.
  const canvasHeight = meta.height + meta.captionBarHeight;
  const session = await openBrowser({ width: meta.width, height: canvasHeight });
  try {
    await session.send('Page.navigate', { url: server.url + '/encoder.html' });
    const timeout = sleep((meta.end + ENCODE_GRACE_SECONDS) * 1000).then(() => ({ error: 'encoding timed out' }));
    const result = await Promise.race([posted, timeout]);
    if (result.error) throw new Error('The video could not be encoded: ' + result.error);
    if (!result.data.length) throw new Error('The video could not be encoded: the recorder produced no data.');
    return result;
  } finally {
    await session.close();
    server.close();
  }
}

function sendText(res, text, type) {
  res.writeHead(200, { 'Content-Type': type });
  res.end(text);
}

function sendFile(res, file, type) {
  if (!fs.existsSync(file)) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { 'Content-Type': type });
  fs.createReadStream(file).pipe(res);
}
