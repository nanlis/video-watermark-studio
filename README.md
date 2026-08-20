# Video Eraser Studio

A browser UI for marking fixed video watermark areas, then exporting a repaired MP4 through a local Bun + FFmpeg backend.

## What works on GitHub Pages

GitHub Pages hosts the static interface so external users can open the UI, load a local video in the browser, preview frames, and draw multiple repair areas.

GitHub Pages cannot run Bun or FFmpeg, so export processing is disabled there. To process video, run the backend locally or deploy `server.ts` to a real server that has FFmpeg installed.

## Make the public site actually process videos

The public URL needs a real backend because video export runs through FFmpeg.
GitHub Pages can stay as the public UI, but `/api/process` must point to a deployed backend.

Recommended setup:

1. Deploy this repository as a Docker web service on Render, Railway, Fly.io, a VPS, or another host that supports long-running HTTP services.
2. Make sure the host exposes `PORT` and has FFmpeg available. The included `Dockerfile` installs FFmpeg automatically.
3. Open the deployed backend URL and check:

```text
https://your-backend.example.com/api/health
```

4. To keep using GitHub Pages as the public UI, rebuild Pages with:

```bash
VITE_API_BASE=https://your-backend.example.com bun run build
```

For Render, this repository includes `render.yaml`; connect the GitHub repo to Render and create a Docker web service. Render will use the included `Dockerfile`.

For one public URL that both displays the UI and processes video, use the backend host URL directly instead of GitHub Pages.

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

## Long-video job API

The long-video path uses a small in-process job queue. Upload returns immediately with a job ID, the browser polls FFmpeg progress, and completed output stays available briefly for download.

POST /api/jobs accepts the same multipart fields as the UI and returns 202 with a job ID.

- GET /api/jobs/:id for status and progress
- GET /api/jobs/:id/download for the completed MP4
- DELETE /api/jobs/:id to cancel queued or active work

Useful environment variables:

- MAX_UPLOAD_MB (default 300)
- MAX_QUEUE_LENGTH (default 4)
- JOB_RETENTION_MINUTES (default 15)
- CORS_ORIGIN (default *)

## Features

- Multiple repair boxes
- Frame stepping and playback controls
- FFmpeg `delogo` export
- Optional denoise, upscale, and sharpen pass
- Audio stream copy when present
