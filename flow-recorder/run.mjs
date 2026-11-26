// Run one plan end to end in one of three modes, composing the other modules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../core/browser.mjs';
import { serveFolder } from '../core/serve.mjs';
import { setViewport, addInitScript } from '../core/page.mjs';
import { fillTemplate } from '../core/output.mjs';
import { runPlan } from './replay.mjs';
import { startRecording, createTimeline, toVtt } from './record.mjs';
import { encodeVideo } from './encode.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * What each mode produces:
 *   run    pass or fail only. Fastest; nothing is written.
 *   shots  pass or fail, plus a screenshot per step.
 *   video  screenshots and a captioned video. Slowest: replays at reading pace, then encodes.
 */
export const MODES = ['run', 'shots', 'video'];

const FPS = 20;
// Height of the strip under the picture that holds the caption. Even, like the viewport
// height, because H.264 needs even frame dimensions.
const CAPTION_BAR_HEIGHT = 104;

/**
 * @param {import('./plan.mjs').Plan} plan
 * @param {{ mode: 'run' | 'shots' | 'video', outDir?: string }} options
 *   `outDir` is required for shots and video. It must already exist and be empty.
 * @returns {Promise<Outcome>}
 *
 * @typedef {object} Outcome  The replay Result (see replay.mjs) plus:
 * @property {string} name
 * @property {string} file      Plan file name.
 * @property {string} mode
 * @property {number} stepsDone
 * @property {string | null} video    File name of the video in outDir.
 * @property {number} seconds         Length of the video.
 * @property {string | null} videoError  Why a requested video was not produced.
 */
export async function runWalkthrough(plan, { mode, outDir }) {
  if (!MODES.includes(mode)) throw new Error(`Unknown mode "${mode}". Use one of: ${MODES.join(', ')}.`);
  if (mode !== 'run' && !outDir) throw new Error(`Mode "${mode}" needs an output folder.`);

  const wantVideo = mode === 'video';
  const viewport = evenSize(plan.viewport);
  const site = plan.base.url ? null : await serveFolder(path.resolve(plan.folder, plan.base.dir || '.'));
  const baseUrl = plan.base.url ? plan.base.url.replace(/\/$/, '') : site.url;
  const session = await openBrowser(viewport);
  let recording = null;

  try {
    await setViewport(session, { ...viewport, phoneUserAgent: false });
    // A scrollbar would be captured in every frame and shift the layout by its width.
    await session.send('Emulation.setScrollbarsHidden', { hidden: true });
    if (plan.init) await addInitScript(session, plan.init);

    const timeline = createTimeline();
    if (wantVideo) recording = await startRecording(session, viewport);

    const result = await runPlan(session, { ...plan, viewport }, {
      baseUrl,
      paced: wantVideo,
      stillsDir: mode === 'run' ? null : path.join(outDir, 'steps'),
      hooks: wantVideo ? timeline.hooks : {},
    });

    const outcome = {
      ...result,
      name: plan.name,
      description: plan.description,
      file: path.basename(plan.file),
      mode,
      stepsDone: result.steps.filter(step => !step.failed).length,
      steps: result.steps.map(step => ({ ...step, img: step.img ? `steps/${step.img}` : null, t: 0 })),
      video: null,
      seconds: 0,
      videoError: null,
      generated: new Date().toISOString(),
    };

    if (wantVideo) await addVideo(outcome, recording, timeline, { ...viewport, totalSteps: plan.steps.length }, outDir);
    return outcome;
  } finally {
    recording?.discard();
    await session.close();
    site?.close();
  }
}

/** Encode the recording into outDir and fill in the outcome's video fields. A failed encode is recorded, not thrown. */
async function addVideo(outcome, recording, timeline, layout, outDir) {
  const frames = await recording.stop();
  if (!frames.length) {
    outcome.videoError = 'no frames were captured';
    return;
  }
  const meta = timeline.toMeta(frames, { ...layout, fps: FPS, captionBarHeight: CAPTION_BAR_HEIGHT });
  for (const step of outcome.steps) step.t = meta.steps.find(s => s.n === step.n)?.t ?? 0;
  fs.writeFileSync(path.join(outDir, 'captions.vtt'), toVtt(meta.steps, meta.end));
  try {
    const video = await encodeVideo({ framesDir: recording.dir, meta });
    outcome.video = `walkthrough.${video.ext}`;
    outcome.seconds = +meta.end.toFixed(1);
    fs.writeFileSync(path.join(outDir, outcome.video), video.data);
  } catch (error) {
    outcome.videoError = error.message;
  }
}

function evenSize({ width, height }) {
  return { width: width - (width % 2), height: height - (height % 2) };
}

/** Write the single-walkthrough page (video plus written steps) into outDir. */
export function writePlayerPage(outcome, outDir, siteLabel = '') {
  const data = { ...outcome, site: siteLabel };
  fs.writeFileSync(path.join(outDir, 'index.html'), fillTemplate(path.join(HERE, 'player.html'), data, { title: outcome.name }));
}

/** One line for the terminal: PASS or FAIL, the name, and why it failed. */
export function summaryLine(outcome) {
  const status = outcome.passed ? 'PASS' : 'FAIL';
  const why = outcome.passed ? '' : '  ' + outcome.failure;
  const count = outcome.problems.length;
  const noted = count ? `  [${count} console or network problem${count > 1 ? 's' : ''}]` : '';
  const video = outcome.videoError ? `  [no video: ${outcome.videoError}]` : '';
  return `${status}  ${outcome.name}${why}${noted}${video}`;
}
