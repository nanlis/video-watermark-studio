import { mkdir, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const root = import.meta.dir;
const dist = join(root, "dist");
const runtime = join(root, ".runtime");
const port = Number(Bun.env.PORT ?? 8790);
const hostname = Bun.env.HOST ?? "0.0.0.0";
const maxUploadMb = Number(Bun.env.MAX_UPLOAD_MB ?? 300);
const maxQueueLength = Number(Bun.env.MAX_QUEUE_LENGTH ?? 4);
const jobRetentionMs = Number(Bun.env.JOB_RETENTION_MINUTES ?? 15) * 60_000;
const corsHeaders = {
  "access-control-allow-origin": Bun.env.CORS_ORIGIN ?? "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type",
};

type VideoInfo = { width: number; height: number; durationSeconds: number };
type DelogoRect = { x: number; y: number; w: number; h: number };
type EnhanceOptions = {
  enabled: boolean;
  scale: 1 | 1.5 | 2;
  sharpness: "light" | "medium" | "strong";
  denoise: boolean;
};
type JobState = "queued" | "processing" | "completed" | "failed" | "cancelled";
type Job = {
  id: string;
  state: JobState;
  progress: number;
  message: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  inputPath: string;
  outputPath: string;
  jobDir: string;
  originalName: string;
  durationSeconds: number;
  rects: DelogoRect[];
  crf: number;
  preset: string;
  enhance: EnhanceOptions;
  cancelRequested: boolean;
  process?: ReturnType<typeof Bun.spawn>;
  cleanupTimer?: ReturnType<typeof setTimeout>;
};

const jobs = new Map<string, Job>();
const queue: string[] = [];
let workerRunning = false;

function findExecutable(name: "ffmpeg" | "ffprobe"): string {
  const candidates = [
    name,
    join(
      Bun.env.LOCALAPPDATA ?? "",
      "Microsoft",
      "WinGet",
      "Packages",
      "Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe",
      "ffmpeg-8.1.2-full_build",
      "bin",
      name + ".exe",
    ),
  ];
  for (const candidate of candidates) {
    if (candidate === name) {
      const locator = process.platform === "win32" ? ["cmd", "/c", "where", name] : ["which", name];
      const probe = Bun.spawnSync(locator, { stdout: "pipe", stderr: "ignore" });
      if (probe.exitCode === 0) {
        const first = new TextDecoder().decode(probe.stdout).split(/\r?\n/).find(Boolean);
        if (first) return first.trim();
      }
      continue;
    }
    if (Bun.file(candidate).size !== 0) return candidate;
  }
  throw new Error(name + " was not found. Install FFmpeg or add it to PATH.");
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function textError(message: string, status = 500): Response {
  return new Response(message, {
    status,
    headers: { ...corsHeaders, "content-type": "text/plain; charset=utf-8" },
  });
}

function parseIntField(form: FormData, key: string, fallback: number): number {
  const value = Number.parseInt(String(form.get(key) ?? ""), 10);
  return Number.isFinite(value) ? value : fallback;
}

function parseRects(form: FormData): DelogoRect[] {
  const raw = form.get("rects");
  if (typeof raw === "string" && raw.trim()) {
    let parsed: Array<Partial<DelogoRect>>;
    try {
      parsed = JSON.parse(raw) as Array<Partial<DelogoRect>>;
    } catch {
      throw new Error("Invalid repair areas JSON.");
    }
    if (!Array.isArray(parsed)) throw new Error("Repair areas must be an array.");
    return parsed
      .map((rect) => ({
        x: Math.max(0, Math.round(Number(rect.x ?? 0))),
        y: Math.max(0, Math.round(Number(rect.y ?? 0))),
        w: Math.max(1, Math.round(Number(rect.w ?? 1))),
        h: Math.max(1, Math.round(Number(rect.h ?? 1))),
      }))
      .filter((rect) => rect.w > 0 && rect.h > 0);
  }
  return [{
    x: Math.max(0, parseIntField(form, "x", 0)),
    y: Math.max(0, parseIntField(form, "y", 0)),
    w: Math.max(1, parseIntField(form, "w", 1)),
    h: Math.max(1, parseIntField(form, "h", 1)),
  }];
}

function parseEnhanceOptions(form: FormData): EnhanceOptions {
  const rawScale = Number.parseFloat(String(form.get("scale") ?? "2"));
  const sharpnessRaw = String(form.get("sharpness") ?? "medium");
  const sharpness = ["light", "medium", "strong"].includes(sharpnessRaw)
    ? (sharpnessRaw as EnhanceOptions["sharpness"])
    : "medium";
  return {
    enabled: String(form.get("enhance") ?? "0") === "1",
    scale: rawScale === 1 || rawScale === 1.5 || rawScale === 2 ? rawScale : 2,
    sharpness,
    denoise: String(form.get("denoise") ?? "0") === "1",
  };
}

function clampRect(rect: DelogoRect, info: VideoInfo): DelogoRect {
  const minSize = 2;
  const margin = 1;
  const maxX = Math.max(margin, info.width - minSize - margin);
  const maxY = Math.max(margin, info.height - minSize - margin);
  const x = Math.max(margin, Math.min(rect.x, maxX));
  const y = Math.max(margin, Math.min(rect.y, maxY));
  return {
    x,
    y,
    w: Math.max(minSize, Math.min(rect.w, info.width - x - margin)),
    h: Math.max(minSize, Math.min(rect.h, info.height - y - margin)),
  };
}

function buildEnhanceFilters(options: EnhanceOptions): string[] {
  if (!options.enabled) return [];
  const filters: string[] = [];
  if (options.denoise) filters.push("hqdn3d=1.5:1.5:6:6");
  if (options.scale !== 1) {
    filters.push("scale=trunc(iw*" + options.scale + "/2)*2:trunc(ih*" + options.scale + "/2)*2:flags=lanczos");
  }
  const sharpnessByLevel = {
    light: "unsharp=5:5:0.55:3:3:0.25",
    medium: "unsharp=5:5:0.85:3:3:0.35",
    strong: "unsharp=7:7:1.05:5:5:0.45",
  } satisfies Record<EnhanceOptions["sharpness"], string>;
  filters.push(sharpnessByLevel[options.sharpness]);
  return filters;
}

async function getVideoInfo(inputPath: string): Promise<VideoInfo> {
  const ffprobe = findExecutable("ffprobe");
  const proc = Bun.spawn([
    ffprobe,
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height:format=duration",
    "-of", "json",
    inputPath,
  ], { stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(stderr || "Could not inspect video.");
  const payload = JSON.parse(stdout) as {
    streams?: Array<{ width?: number; height?: number }>;
    format?: { duration?: string };
  };
  const stream = payload.streams?.[0];
  if (!stream?.width || !stream.height) throw new Error("Could not find a video stream.");
  return {
    width: stream.width,
    height: stream.height,
    durationSeconds: Math.max(0, Number(payload.format?.duration ?? 0)),
  };
}

function publicError(message: string): string {
  if (/invalid|no such file|could not|error opening|failed/i.test(message)) {
    return "FFmpeg 无法处理这个视频，请换一个 MP4 或关闭增强选项后重试。";
  }
  return "视频处理失败，请稍后重试。";
}

function jobView(job: Job): Record<string, unknown> {
  return {
    id: job.id,
    state: job.state,
    progress: Math.round(job.progress),
    message: job.message,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    durationSeconds: job.durationSeconds,
    downloadUrl: job.state === "completed" ? "/api/jobs/" + job.id + "/download" : undefined,
  };
}

function updateJob(job: Job, patch: Partial<Pick<Job, "state" | "progress" | "message" | "error" | "durationSeconds">>): void {
  Object.assign(job, patch, { updatedAt: new Date().toISOString() });
}

async function consumeProgress(job: Job, proc: ReturnType<typeof Bun.spawn>): Promise<string> {
  if (!proc.stderr) return "";
  const reader = proc.stderr.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let logs = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const separator = line.indexOf("=");
        if (separator > 0) {
          const key = line.slice(0, separator);
          const value = line.slice(separator + 1);
          if (key === "out_time_ms" && job.durationSeconds > 0) {
            const elapsed = Number(value) / 1_000_000;
            const progress = Math.min(99, elapsed / job.durationSeconds * 100);
            updateJob(job, { progress, message: "Processing " + Math.round(progress) + "%" });
          } else if (key === "progress" && value === "end") {
            updateJob(job, { progress: 99, message: "Preparing download..." });
          }
        } else if (line.trim()) {
          logs = (logs + line + "\n").slice(-16_000);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  return logs;
}

async function cleanupJob(job: Job): Promise<void> {
  if (job.cleanupTimer) clearTimeout(job.cleanupTimer);
  await rm(job.jobDir, { recursive: true, force: true });
  jobs.delete(job.id);
}

function scheduleCleanup(job: Job): void {
  job.cleanupTimer = setTimeout(() => void cleanupJob(job), jobRetentionMs);
}

async function runJob(job: Job): Promise<void> {
  updateJob(job, { state: "processing", progress: 1, message: "Inspecting video..." });
  try {
    const info = await getVideoInfo(job.inputPath);
    updateJob(job, { durationSeconds: info.durationSeconds, progress: 3, message: "Starting FFmpeg..." });
    const repairFilters = job.rects.map((rect) => {
      const safe = clampRect(rect, info);
      return "delogo=x=" + safe.x + ":y=" + safe.y + ":w=" + safe.w + ":h=" + safe.h + ":show=0";
    });
    const filter = [...repairFilters, ...buildEnhanceFilters(job.enhance)].join(",");
    const args = [
      "-y", "-hide_banner", "-loglevel", "error", "-i", job.inputPath,
      "-map", "0:v:0", "-map", "0:a?", "-vf", filter,
      "-c:v", "libx264", "-preset", job.preset, "-crf", String(job.crf),
      "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
      "-progress", "pipe:2", "-nostats", job.outputPath,
    ];
    const proc = Bun.spawn([findExecutable("ffmpeg"), ...args], { stdout: "ignore", stderr: "pipe" });
    job.process = proc;
    const [exitCode, logs] = await Promise.all([proc.exited, consumeProgress(job, proc)]);
    job.process = undefined;
    if (job.cancelRequested) {
      updateJob(job, { state: "cancelled", progress: 0, message: "Cancelled" });
      scheduleCleanup(job);
      return;
    }
    if (exitCode !== 0) {
      console.error("[video-job:" + job.id + "] FFmpeg exit " + exitCode + ": " + logs);
      updateJob(job, { state: "failed", progress: 0, message: publicError(logs), error: publicError(logs) });
      scheduleCleanup(job);
      return;
    }
    updateJob(job, { state: "completed", progress: 100, message: "Done. Download the MP4." });
    scheduleCleanup(job);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[video-job:" + job.id + "] " + detail);
    const cancelled = job.cancelRequested;
    updateJob(job, {
      state: cancelled ? "cancelled" : "failed",
      progress: 0,
      message: cancelled ? "Cancelled" : publicError(detail),
      error: cancelled ? undefined : publicError(detail),
    });
    scheduleCleanup(job);
  }
}

async function pumpQueue(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (queue.length) {
      const id = queue.shift();
      if (!id) continue;
      const job = jobs.get(id);
      if (!job || job.state !== "queued") continue;
      await runJob(job);
    }
  } finally {
    workerRunning = false;
  }
}

async function createJob(request: Request): Promise<Response> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  const maxBytes = maxUploadMb * 1024 * 1024;
  if (contentLength > maxBytes + 1_000_000) return textError("Video is too large. Limit is " + maxUploadMb + " MB.", 413);
  if (queue.length >= maxQueueLength) return textError("The processing queue is full. Try again in a moment.", 503);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return textError("Could not read the uploaded video.", 400);
  }
  const video = form.get("video");
  if (!(video instanceof File)) return textError("Missing video file.", 400);
  if (video.size > maxBytes) return textError("Video is too large. Limit is " + maxUploadMb + " MB.", 413);
  let rects: DelogoRect[];
  try {
    rects = parseRects(form);
  } catch (error) {
    return textError(error instanceof Error ? error.message : "Invalid repair areas.", 400);
  }
  if (!rects.length) return textError("Missing repair areas.", 400);

  await mkdir(runtime, { recursive: true });
  const id = crypto.randomUUID();
  const jobDir = join(runtime, id);
  const inputPath = join(jobDir, "input-video");
  const outputPath = join(jobDir, "cleaned.mp4");
  await mkdir(jobDir, { recursive: true });
  try {
    await Bun.write(inputPath, video);
  } catch {
    await rm(jobDir, { recursive: true, force: true });
    return textError("Could not save the uploaded video.", 500);
  }
  const requestedPreset = String(form.get("preset") ?? "veryfast");
  const job: Job = {
    id,
    state: "queued",
    progress: 0,
    message: "Queued for processing...",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    inputPath,
    outputPath,
    jobDir,
    originalName: video.name || "video.mp4",
    durationSeconds: 0,
    rects,
    crf: Math.max(16, Math.min(32, parseIntField(form, "crf", 23))),
    preset: ["ultrafast", "veryfast", "medium"].includes(requestedPreset) ? requestedPreset : "veryfast",
    enhance: parseEnhanceOptions(form),
    cancelRequested: false,
  };
  jobs.set(id, job);
  queue.push(id);
  void pumpQueue();
  return jsonResponse({ ...jobView(job), statusUrl: "/api/jobs/" + id, downloadUrl: undefined }, 202);
}

async function handleJob(request: Request, id: string, action?: string): Promise<Response> {
  const job = jobs.get(id);
  if (!job) return textError("Job not found or expired.", 404);
  if (action === "download") {
    if (job.state !== "completed") return textError("The video is not ready yet.", 409);
    const file = Bun.file(job.outputPath);
    if (!(await file.exists())) return textError("The output has expired.", 410);
    const baseName = job.originalName.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.[^.]+$/, "") || "cleaned";
    return new Response(file, {
      headers: {
        ...corsHeaders,
        "content-type": "video/mp4",
        "content-disposition": "attachment; filename=\"" + baseName + "_cleaned.mp4\"",
      },
    });
  }
  if (request.method === "DELETE") {
    if (job.state === "queued") {
      updateJob(job, { state: "cancelled", progress: 0, message: "Cancelled" });
      scheduleCleanup(job);
    } else if (job.state === "processing") {
      job.cancelRequested = true;
      job.process?.kill();
      updateJob(job, { message: "Cancelling..." });
    }
    return jsonResponse({ ok: true, state: job.state });
  }
  return jsonResponse(jobView(job));
}

function contentType(path: string): string {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".ico")) return "image/x-icon";
  return "application/octet-stream";
}

async function serveStatic(url: URL): Promise<Response> {
  const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const safeRoot = resolve(dist);
  const target = resolve(dist, "." + requested);
  const relativeTarget = relative(safeRoot, target);
  if (relativeTarget.startsWith("..")) return textError("Forbidden", 403);
  let file = Bun.file(target);
  if (!(await file.exists())) file = Bun.file(join(dist, "index.html"));
  return new Response(file, {
    headers: { ...corsHeaders, "content-type": contentType(file.name ?? target) },
  });
}

Bun.serve({
  hostname,
  port,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
    if ((url.pathname === "/api/jobs" || url.pathname === "/api/process") && request.method === "POST") return createJob(request);
    const match = url.pathname.match(/^\/api\/jobs\/([^/]+)(?:\/(download))?$/);
    if (match) return handleJob(request, match[1], match[2]);
    if (url.pathname === "/api/health") {
      try {
        return jsonResponse({
          ok: true,
          ffmpeg: findExecutable("ffmpeg"),
          ffprobe: findExecutable("ffprobe"),
          queueLength: queue.length,
          activeJobs: [...jobs.values()].filter((job) => job.state === "processing").length,
        });
      } catch (error) {
        return jsonResponse({ ok: false, error: error instanceof Error ? error.message : "FFmpeg unavailable" }, 503);
      }
    }
    return serveStatic(url);
  },
});

console.log("Video Eraser Studio running at http://" + hostname + ":" + port);
