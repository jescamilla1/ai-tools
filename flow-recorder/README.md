# flow-recorder

Replay a route through a website from a short list of steps: as a quick pass or fail check, as screenshots, or as a captioned video.

```
node walkthrough.mjs plan.json                      a captioned video of one plan
node walkthrough.mjs plan.json --mode shots         a screenshot per step
node walkthrough.mjs plan.json --mode run           pass or fail only
node flows.mjs flows/                               every plan in a folder, with a video each, on one page
node flows.mjs flows/ --mode run                    every plan, pass or fail only
node flows.mjs flows/ --video-on fail               check all quickly, record only the ones that fail
```

The video shows a moving pointer, a ring around each target, a ripple on each click, and a caption bar under the picture. It is encoded by the browser itself, so there is nothing to install: no ffmpeg, no packages.

See [SKILL.md](SKILL.md) for the plan format.

## How it is put together

Each file does one job and can be used on its own.

| File | Job |
|---|---|
| `plan.mjs` | Load and validate a plan. `loadPlan`, `validatePlan`, `actionOf` |
| `replay.mjs` | Replay a plan in the browser and check expectations. `runPlan`, `checkExpect`. Knows nothing about video; it reports what happens through hooks |
| `record.mjs` | Capture frames and collect a timeline of events. `startRecording`, `createTimeline`, `toVtt` |
| `encode.mjs` + `encoder.html` | Turn frames and a timeline into a video file. `encodeVideo` |
| `run.mjs` | Compose the above for one plan in one mode. `runWalkthrough` |
| `walkthrough.mjs`, `flows.mjs` | Command-line entries. `flows.mjs` also exports `runFlows` and `findPlanFiles` |
| `player.html`, `flows.html` | Page templates |

Browser control, the local server, pointer input and output-folder safety come from [`../lib`](../lib).

## Limits

- Desktop viewport only; no phone layout or touch indicator yet.
- No narration audio. Captions are text.
- Encoding runs in real time, so a 30-second video takes about 30 seconds to encode.
- A click that changes the page without loading a new one (a single-page app route) is detected only if the address changes.
