// Record what the browser shows while a plan replays: the frames, and a timeline of
// what happened when (captions, pointer path, clicks, rings), for the encoder to draw.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FRAME_QUALITY = 82;
// Chrome stamps frames with its own clock. If that ever disagrees with ours by more than
// this, the stamps are on a different time base and the arrival time is used instead.
const MAX_CLOCK_DRIFT_SECONDS = 5;
// The video runs this long past the last event, so it does not cut off abruptly.
const TAIL_SECONDS = 0.6;
const FAIL_HOLD_SECONDS = 2.4;

const now = () => Date.now() / 1000;

/**
 * Start capturing frames of the page.
 * Chrome sends a frame only when the picture changes, so a still page produces none;
 * the encoder holds the last frame until the next one.
 *
 * @returns {Promise<{ stop: () => Promise<Frame[]>, dir: string, discard: () => void }>}
 *   `stop` ends the capture and returns the frames in order. `dir` holds the frame
 *   files. `discard` deletes them.
 * @typedef {{ t: number, file: string }} Frame  `t` in seconds, `file` relative to `dir`.
 */
export async function startRecording(session, { width, height }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walkthrough-frames-'));
  const frames = [];

  const stopListening = session.on(event => {
    if (event.method !== 'Page.screencastFrame') return;
    const { data, metadata, sessionId } = event.params;
    const arrived = now();
    const stamped = metadata.timestamp;
    const t = stamped && Math.abs(stamped - arrived) < MAX_CLOCK_DRIFT_SECONDS ? stamped : arrived;
    const file = `${frames.length}.jpg`;
    fs.writeFileSync(path.join(dir, file), Buffer.from(data, 'base64'));
    frames.push({ t, file });
    // Chrome sends the next frame only after this one is acknowledged.
    session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });

  await session.send('Page.startScreencast', {
    format: 'jpeg',
    quality: FRAME_QUALITY,
    maxWidth: width,
    maxHeight: height,
    everyNthFrame: 1,
  });

  return {
    dir,
    async stop() {
      await session.send('Page.stopScreencast');
      stopListening();
      return frames;
    },
    discard() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Collect the events of a replay. Pass `timeline.hooks` to `runPlan`, then call
 * `timeline.toMeta` to get everything the encoder needs, with times made relative to
 * the first frame.
 */
export function createTimeline() {
  const steps = [];    // { n, t, text, end }
  const pointer = [];  // { t, x, y }
  const clicks = [];   // { t, x, y }
  const rings = [];    // { t0, t1, x, y, w, h }
  let fail = null;     // { t, text }

  const hooks = {
    onStepStart: (n, text) => steps.push({ n, t: now(), text, end: null }),
    onStepEnd: n => {
      const step = steps.find(s => s.n === n);
      if (step) step.end = now();
    },
    onPointerMove: ({ x, y }) => pointer.push({ t: now(), x, y }),
    onClick: ({ x, y }) => clicks.push({ t: now(), x, y }),
    onRing: (box, seconds) => rings.push({ t0: now(), t1: now() + seconds, ...box }),
    onFail: text => { fail = { t: now(), text }; },
  };

  /**
   * @param {Frame[]} frames
   * @param {{ width: number, height: number, totalSteps: number, fps: number, captionBarHeight: number }} layout
   */
  function toMeta(frames, layout) {
    const origin = frames[0].t;
    const rel = t => +Math.max(0, t - origin).toFixed(3);

    const lastEvent = Math.max(
      frames.at(-1).t,
      ...steps.map(s => s.end || s.t),
      fail ? fail.t + FAIL_HOLD_SECONDS : 0,
    );

    return {
      ...layout,
      end: rel(lastEvent) + TAIL_SECONDS,
      frames: frames.map(f => ({ t: rel(f.t), file: f.file })),
      // Every step is listed, captioned or not, so each has its own start time.
      steps: steps.map(s => ({ n: s.n, t: rel(s.t), text: s.text })),
      pointer: pointer.map(p => ({ t: rel(p.t), x: Math.round(p.x), y: Math.round(p.y) })),
      clicks: clicks.map(c => ({ t: rel(c.t), x: Math.round(c.x), y: Math.round(c.y) })),
      rings: rings.map(r => ({ t0: rel(r.t0), t1: rel(r.t1), x: r.x, y: r.y, w: r.w, h: r.h })),
      fail: fail ? { t: rel(fail.t), text: fail.text } : null,
    };
  }

  return { hooks, toMeta };
}

/**
 * Captions as a WebVTT subtitle file. Each caption runs until the next step starts.
 * @param {{ t: number, text: string }[]} steps  From `toMeta`.
 * @param {number} end  Length of the video in seconds.
 */
export function toVtt(steps, end) {
  const stamp = seconds => {
    const ms = Math.round(seconds * 1000);
    const pad = (value, length = 2) => String(value).padStart(length, '0');
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
  };
  // "-->" and blank lines are structural in WebVTT and would break the file inside a caption.
  const clean = text => text.replace(/-->/g, '→').replace(/\s*\n\s*/g, ' ');

  const cues = steps
    .map((step, index) => ({ ...step, until: steps[index + 1]?.t ?? end }))
    .filter(step => step.text)
    .map((step, index) => `${index + 1}\n${stamp(step.t)} --> ${stamp(step.until)}\n${clean(step.text)}\n`);
  return 'WEBVTT\n\n' + cues.join('\n');
}
