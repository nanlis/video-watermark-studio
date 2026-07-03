# Video Eraser Studio

A browser UI for marking fixed video watermark areas, then exporting a repaired MP4 through a local Bun + FFmpeg backend.

## What works on GitHub Pages

GitHub Pages hosts the static interface so external users can open the UI, load a local video in the browser, preview frames, and draw multiple repair areas.

GitHub Pages cannot run Bun or FFmpeg, so export processing is disabled there. To process video, run the backend locally or deploy `server.ts` to a real server that has FFmpeg installed.

## Local use

```bash
bun install
bun run build
bun run serve
```

Open:

```text
http://127.0.0.1:8790/
```

## Features

- Multiple repair boxes
- Frame stepping and playback controls
- FFmpeg `delogo` export
- Optional denoise, upscale, and sharpen pass
- Audio stream copy when present
