# walkthrough

Record a captioned video of how to get somewhere on a website, from a short list of steps.

```
node walkthrough.mjs steps.json --out out
```

Output: `walkthrough.mp4` (or `.webm` where the browser cannot write MP4), `captions.vtt`, a still per step in `steps/`, and `index.html` with the video and the same route as written steps.

The video shows a moving cursor, a ring around each target, a ripple on each click, and a caption bar under the picture with "Step 2 of 7" and the instruction. It runs in headless Chrome with real mouse and keyboard input, and is encoded in the browser itself, so there is nothing to install: no ffmpeg, no packages.

See [SKILL.md](SKILL.md) for the step format and caption guidance. In Claude Code, ask for it in plain words: "make a walkthrough of how to get to the debt calculator".

## Limits

- Desktop viewport only for now; no phone layout or touch indicator.
- No narration audio. Captions are text.
- Encoding runs in real time, so a 30-second video takes about 30 seconds to encode.
- A site behind a login needs a signed-in starting URL or a test account. Do not put real credentials in a steps file.
