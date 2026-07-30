import { mkdir, rm } from "node:fs/promises";
import { join, normalize, resolve } from "node:path";

const root = import.meta.dir;
const dist = join(root, "dist");
const runtime = join(root, ".runtime");
const port = Number(Bun.env.PORT ?? 8790);
const hostname = Bun.env.HOST ?? "0.0.0.0";
const maxUploadMb = Number(Bun.env.MAX_UPLOAD_MB ?? 300);
const corsHeaders = {
  "access-control-allow-origin": Bun.env.CORS_ORIGIN ?? "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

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
      `${name}.exe`,
    ),
  ];

  for (const candidate of candidates) {
    if (candidate === name) {
      const locator =
        process.platform === "win32"
          ? ["cmd", "/c", "where", name]
          : ["which", name];
      const probe = Bun.spawnSync(locator, {
        stdout: "pipe",
        stderr: "ignore",
      });
      if (probe.exitCode === 0) {
        const first = new TextDecoder()
          .decode(probe.stdout)
          .split(/\r?\n/)
          .find(Boolean);
        if (first) {
          return first.trim();
        }
      }
      continue;
    }

    if (Bun.file(candidate).size !== 0) {
      return candidate;
    }
  }

  throw new Error(`${name} was not found. Install FFmpeg or add it to PATH.`);
}

function findFfmpeg(): string {
  return findExecutable("ffmpeg");
}

type VideoInfo = { width: number; height: number };
type DelogoRect = { x: number; y: number; w: number; h: number };
type EnhanceOptions = {
  enabled: boolean;
  scale: 1 | 1.5 | 2;
  sharpness: "light" | "medium" | "strong";
  denoise: boolean;
};

function getVideoInfo(inputPath: string): VideoInfo {
  const ffprobe = findExecutable("ffprobe");
  const proc = Bun.spawnSync(
    [
      ffprobe,
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height",
      "-of",
      "json",
      inputPath,
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr);
    throw new Error(stderr || "Could not inspect video dimensions.");
  }

  const payload = JSON.parse(new TextDecoder().decode(proc.stdout)) as {
    streams?: Array<{ width?: number; height?: number }>;
  };
  const stream = payload.streams?.[0];
  if (!stream?.width || !stream?.height) {
    throw new Error("Could not find a video stream.");
  }
  return { width: stream.width, height: stream.height };
}

function clampDelogoRect(rect: DelogoRect, info: VideoInfo): DelogoRect {
  const minSize = 2;
  const x = Math.max(0, Math.min(rect.x, info.width - minSize));
  const y = Math.max(0, Math.min(rect.y, info.height - minSize));
  const w = Math.max(minSize, Math.min(rect.w, info.width - x));
  const h = Math.max(minSize, Math.min(rect.h, info.height - y));
  return { x, y, w, h };
}

function parseRects(form: FormData): DelogoRect[] {
  const rawRects = form.get("rects");
  if (typeof rawRects === "string" && rawRects.trim()) {
    let parsed: Array<Partial<DelogoRect>>;
    try {
      parsed = JSON.parse(rawRects) as Array<Partial<DelogoRect>>;
    } catch {
      throw new Error("Invalid repair areas JSON.");
    }
    if (!Array.isArray(parsed)) {
      throw new Error("Repair areas must be an array.");
    }
    return parsed
      .map((rect) => ({
        x: Math.max(0, Math.round(Number(rect.x ?? 0))),
        y: Math.max(0, Math.round(Number(rect.y ?? 0))),
        w: Math.max(1, Math.round(Number(rect.w ?? 1))),
        h: Math.max(1, Math.round(Number(rect.h ?? 1))),
      }))
      .filter((rect) => rect.w > 0 && rect.h > 0);
  }

  return [
    {
      x: Math.max(0, parseIntField(form, "x", 0)),
      y: Math.max(0, parseIntField(form, "y", 0)),
      w: Math.max(1, parseIntField(form, "w", 1)),
      h: Math.max(1, parseIntField(form, "h", 1)),
    },
  ];
}

function jsonError(message: string, status = 500): Response {
  return new Response(message, {
    status,
    headers: { ...corsHeaders, "content-type": "text/plain; charset=utf-8" },
  });
}

function parseIntField(form: FormData, key: string, fallback: number): number {
  const raw = form.get(key);
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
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

function buildEnhanceFilters(options: EnhanceOptions): string[] {
  if (!options.enabled) {
    return [];
  }

  const filters: string[] = [];
  if (options.denoise) {
    filters.push("hqdn3d=1.5:1.5:6:6");
  }
  if (options.scale !== 1) {
    filters.push(
      `scale=trunc(iw*${options.scale}/2)*2:trunc(ih*${options.scale}/2)*2:flags=lanczos`,
    );
  }

  const sharpnessByLevel = {
    light: "unsharp=5:5:0.55:3:3:0.25",
    medium: "unsharp=5:5:0.85:3:3:0.35",
    strong: "unsharp=7:7:1.05:5:5:0.45",
  } satisfies Record<EnhanceOptions["sharpness"], string>;
  filters.push(sharpnessByLevel[options.sharpness]);
  return filters;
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

async function handleProcess(request: Request): Promise<Response> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  const maxBytes = maxUploadMb * 1024 * 1024;
  if (contentLength > maxBytes) {
    return jsonError(`Video is too large. Limit is ${maxUploadMb} MB.`, 413);
  }

  const form = await request.formData();
  const video = form.get("video");
  if (!(video instanceof File)) {
    return jsonError("Missing video file.", 400);
  }
  if (video.size > maxBytes) {
    return jsonError(`Video is too large. Limit is ${maxUploadMb} MB.`, 413);
  }

  let rects: DelogoRect[];
  try {
    rects = parseRects(form);
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : "Invalid repair areas.",
      400,
    );
  }
  if (!rects.length) {
    return jsonError("Missing repair areas.", 400);
  }
  const crf = Math.max(16, Math.min(32, parseIntField(form, "crf", 23)));
  const presetRaw = String(form.get("preset") ?? "veryfast");
  const preset = ["ultrafast", "veryfast", "medium"].includes(presetRaw)
    ? presetRaw
    : "veryfast";
  const enhance = parseEnhanceOptions(form);

  await mkdir(runtime, { recursive: true });
  const jobDir = join(runtime, crypto.randomUUID());
  await mkdir(jobDir, { recursive: true });

  const inputPath = join(jobDir, "input.mp4");
  const outputPath = join(jobDir, "output.mp4");
  await Bun.write(inputPath, await video.arrayBuffer());

  try {
    const ffmpeg = findFfmpeg();
    const videoInfo = getVideoInfo(inputPath);
    const safeRects = rects.map((rect) => clampDelogoRect(rect, videoInfo));
    const repairFilters = safeRects.map(
      (rect) => `delogo=x=${rect.x}:y=${rect.y}:w=${rect.w}:h=${rect.h}:show=0`,
    );
    const filter = [...repairFilters, ...buildEnhanceFilters(enhance)].join(
      ",",
    );
    const args = [
      "-y",
      "-i",
      inputPath,
      "-vf",
      filter,
      "-c:v",
      "libx264",
      "-preset",
      preset,
      "-crf",
      String(crf),
      "-c:a",
      "copy",
      "-movflags",
      "+faststart",
      outputPath,
    ];

    const proc = Bun.spawnSync([ffmpeg, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });

    if (proc.exitCode !== 0) {
      const stderr = new TextDecoder().decode(proc.stderr);
      return jsonError(
        stderr || `FFmpeg failed with exit code ${proc.exitCode}`,
      );
    }

    const result = await Bun.file(outputPath).arrayBuffer();
    return new Response(result, {
      headers: {
        ...corsHeaders,
        "content-type": "video/mp4",
        "content-disposition": 'attachment; filename="cleaned.mp4"',
      },
    });
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
}

async function serveStatic(url: URL): Promise<Response> {
  const requested =
    url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const target = resolve(dist, `.${requested}`);
  const safeRoot = resolve(dist);
  if (!normalize(target).startsWith(safeRoot)) {
    return new Response("Forbidden", { status: 403 });
  }

  let file = Bun.file(target);
  if (!(await file.exists())) {
    file = Bun.file(join(dist, "index.html"));
  }

  return new Response(file, {
    headers: { ...corsHeaders, "content-type": contentType(file.name ?? target) },
  });
}

Bun.serve({
  hostname,
  port,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (url.pathname === "/api/process" && request.method === "POST") {
      return handleProcess(request);
    }
    if (url.pathname === "/api/health") {
      return new Response(
        JSON.stringify({
          ok: true,
          ffmpeg: findFfmpeg(),
          ffprobe: findExecutable("ffprobe"),
        }),
        {
          headers: { ...corsHeaders, "content-type": "application/json" },
        },
      );
    }
    return serveStatic(url);
  },
});

console.log(`Video Eraser Studio running at http://${hostname}:${port}`);
