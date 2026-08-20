import "./styles.css";

type Rect = { x: number; y: number; w: number; h: number };
type Region = Rect & { id: number };
type DragMode = "create" | "move" | "nw" | "ne" | "sw" | "se" | null;

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("App root not found");

app.innerHTML = `
  <main class="shell">
    <header class="titlebar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true"></span>
        <div>
          <strong>Video Eraser Studio</strong>
          <span>local FFmpeg delogo workspace</span>
        </div>
      </div>
      <div class="title-actions">
        <button class="button ghost" id="resetBtn" type="button">Reset</button>
        <button class="button ghost" id="cancelBtn" type="button" hidden>Cancel</button>
        <button class="button primary" id="processBtn" type="button" disabled>Process</button>
      </div>
    </header>

    <section class="workspace">
      <section class="stage-panel">
        <div class="stage-head">
          <div>
            <p class="kicker">Preview</p>
            <h1>Play the video, mark the fixed area, export a cleaned MP4.</h1>
          </div>
          <label class="button file-button">
            Open Video
            <input id="videoInput" type="file" accept="video/mp4,video/quicktime,video/x-m4v,video/webm" />
          </label>
        </div>

        <div class="video-wrap" id="videoWrap">
          <video id="video" playsinline preload="metadata"></video>
          <div class="empty-state" id="emptyState">
            <span class="upload-glyph">+</span>
            <strong>Drop a video here</strong>
            <small>or click Open Video. The file stays on this machine.</small>
          </div>
          <div class="overlay" id="overlay">
          </div>
        </div>

        <div class="transport">
          <button class="icon-button" id="rewindBtn" type="button" title="Back 1 second">-1s</button>
          <button class="icon-button" id="backFrameBtn" type="button" title="Back one frame">-1f</button>
          <button class="icon-button play" id="playBtn" type="button" title="Play or pause">Play</button>
          <button class="icon-button" id="nextFrameBtn" type="button" title="Forward one frame">+1f</button>
          <button class="icon-button" id="forwardBtn" type="button" title="Forward 1 second">+1s</button>
          <input id="timeline" type="range" min="0" max="0" step="0.01" value="0" aria-label="Video timeline" />
          <span id="timeLabel">00:00 / 00:00</span>
        </div>
      </section>

      <aside class="side-panel">
        <section class="card">
          <div class="step">1</div>
          <div>
            <h2>Source</h2>
            <p id="fileLabel">No video selected</p>
            <p class="hint">30s+ clips can take several minutes. Disable clarity boost for faster exports.</p>
          </div>
        </section>

        <section class="card">
          <div class="step">2</div>
          <div>
            <h2>Selection</h2>
            <p id="coordLabel">Play or seek to a visible frame, then drag boxes on the preview.</p>
            <p class="hint">Add multiple boxes for multiple fixed marks. Click a box to select it; drag inside to move; use corners to resize.</p>
            <div class="region-list" id="regionList"></div>
            <div class="inline-actions">
              <button class="button small" id="centerBoxBtn" type="button">Add default</button>
              <button class="button small danger" id="deleteBoxBtn" type="button">Delete selected</button>
              <button class="button small danger" id="clearBoxBtn" type="button">Clear all</button>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="step">3</div>
          <div>
            <h2>Enhance</h2>
            <p>Optional upscale and clarity pass after watermark repair.</p>
            <label class="toggle-row">
              <input id="enhanceInput" type="checkbox" />
              Enable clarity boost
            </label>
            <label class="field">
              Upscale
              <select id="scaleInput">
                <option value="1">1x, sharpen only</option>
                <option value="1.5">1.5x</option>
                <option value="2" selected>2x</option>
              </select>
            </label>
            <label class="field">
              Sharpness
              <select id="sharpnessInput">
                <option value="light">light</option>
                <option value="medium" selected>medium</option>
                <option value="strong">strong</option>
              </select>
            </label>
            <label class="toggle-row">
              <input id="denoiseInput" type="checkbox" />
              Light denoise before sharpening
            </label>
          </div>
        </section>

        <section class="card">
          <div class="step">4</div>
          <div>
            <h2>Output</h2>
            <p>Uses FFmpeg <code>delogo</code>; audio is copied when present.</p>
            <label class="field">
              CRF
              <input id="crfInput" type="number" min="16" max="32" value="23" />
            </label>
            <label class="field">
              Preset
              <select id="presetInput">
                <option value="ultrafast">ultrafast</option>
                <option value="veryfast" selected>veryfast</option>
                <option value="medium">medium</option>
              </select>
            </label>
          </div>
        </section>

        <section class="progress-card">
          <div class="progress-track" id="progressTrack" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
            <span id="progressBar"></span>
          </div>
          <p id="statusLabel" role="status" aria-live="polite">Waiting for video</p>
          <a class="button download" id="downloadLink" hidden>Download MP4</a>
        </section>
      </aside>
    </section>
  </main>
`;

const input = document.querySelector<HTMLInputElement>("#videoInput")!;
const video = document.querySelector<HTMLVideoElement>("#video")!;
const videoWrap = document.querySelector<HTMLDivElement>("#videoWrap")!;
const emptyState = document.querySelector<HTMLDivElement>("#emptyState")!;
const overlay = document.querySelector<HTMLDivElement>("#overlay")!;
const processBtn = document.querySelector<HTMLButtonElement>("#processBtn")!;
const cancelBtn = document.querySelector<HTMLButtonElement>("#cancelBtn")!;
const resetBtn = document.querySelector<HTMLButtonElement>("#resetBtn")!;
const playBtn = document.querySelector<HTMLButtonElement>("#playBtn")!;
const rewindBtn = document.querySelector<HTMLButtonElement>("#rewindBtn")!;
const forwardBtn = document.querySelector<HTMLButtonElement>("#forwardBtn")!;
const backFrameBtn =
  document.querySelector<HTMLButtonElement>("#backFrameBtn")!;
const nextFrameBtn =
  document.querySelector<HTMLButtonElement>("#nextFrameBtn")!;
const timeline = document.querySelector<HTMLInputElement>("#timeline")!;
const timeLabel = document.querySelector<HTMLSpanElement>("#timeLabel")!;
const fileLabel = document.querySelector<HTMLParagraphElement>("#fileLabel")!;
const coordLabel = document.querySelector<HTMLParagraphElement>("#coordLabel")!;
const regionList = document.querySelector<HTMLDivElement>("#regionList")!;
const centerBoxBtn =
  document.querySelector<HTMLButtonElement>("#centerBoxBtn")!;
const deleteBoxBtn =
  document.querySelector<HTMLButtonElement>("#deleteBoxBtn")!;
const clearBoxBtn = document.querySelector<HTMLButtonElement>("#clearBoxBtn")!;
const enhanceInput = document.querySelector<HTMLInputElement>("#enhanceInput")!;
const scaleInput = document.querySelector<HTMLSelectElement>("#scaleInput")!;
const sharpnessInput =
  document.querySelector<HTMLSelectElement>("#sharpnessInput")!;
const denoiseInput = document.querySelector<HTMLInputElement>("#denoiseInput")!;
const crfInput = document.querySelector<HTMLInputElement>("#crfInput")!;
const presetInput = document.querySelector<HTMLSelectElement>("#presetInput")!;
const progressTrack = document.querySelector<HTMLDivElement>("#progressTrack")!;
const progressBar = document.querySelector<HTMLSpanElement>("#progressBar")!;
const statusLabel =
  document.querySelector<HTMLParagraphElement>("#statusLabel")!;
const downloadLink =
  document.querySelector<HTMLAnchorElement>("#downloadLink")!;

let selectedFile: File | null = null;
let objectUrl = "";
let outputUrl = "";
let regions: Region[] = [];
let activeRegionId: number | null = null;
let nextRegionId = 1;
let dragMode: DragMode = null;
let dragStart = { x: 0, y: 0 };
let regionStart: Region | null = null;
let estimatedFps = 30;
let apiAvailable = false;
let activeJobId: string | null = null;
const apiBase =
  import.meta.env.VITE_API_BASE ??
  (location.hostname.endsWith("github.io")
    ? "https://video-watermark-studio.onrender.com"
    : "");

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.floor(safe / 60);
  const remain = Math.floor(safe % 60);
  return `${minutes.toString().padStart(2, "0")}:${remain.toString().padStart(2, "0")}`;
}

function setStatus(text: string, pct?: number): void {
  statusLabel.textContent = text;
  if (typeof pct === "number") {
    const safePct = Math.max(0, Math.min(100, pct));
    progressBar.style.width = `${safePct}%`;
    progressTrack.setAttribute("aria-valuenow", String(Math.round(safePct)));
  }
}

function getVideoDisplayRect(): Rect {
  const bounds = videoWrap.getBoundingClientRect();
  if (!video.videoWidth || !video.videoHeight) {
    return { x: 0, y: 0, w: bounds.width, h: bounds.height };
  }
  const sourceRatio = video.videoWidth / video.videoHeight;
  const boxRatio = bounds.width / bounds.height;
  if (boxRatio > sourceRatio) {
    const h = bounds.height;
    const w = h * sourceRatio;
    return { x: (bounds.width - w) / 2, y: 0, w, h };
  }
  const w = bounds.width;
  const h = w / sourceRatio;
  return { x: 0, y: (bounds.height - h) / 2, w, h };
}

function clampRect(next: Rect): Rect {
  const box = getVideoDisplayRect();
  const min = 16;
  const w = Math.max(min, Math.min(next.w, box.w));
  const h = Math.max(min, Math.min(next.h, box.h));
  const x = Math.max(box.x, Math.min(next.x, box.x + box.w - w));
  const y = Math.max(box.y, Math.min(next.y, box.y + box.h - h));
  return { x, y, w, h };
}

function screenToStage(event: PointerEvent): { x: number; y: number } {
  const bounds = videoWrap.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function getRealVideoRect(stageRect: Rect): Rect {
  const box = getVideoDisplayRect();
  const scaleX = video.videoWidth / box.w;
  const scaleY = video.videoHeight / box.h;
  return {
    x: Math.round((stageRect.x - box.x) * scaleX),
    y: Math.round((stageRect.y - box.y) * scaleY),
    w: Math.round(stageRect.w * scaleX),
    h: Math.round(stageRect.h * scaleY),
  };
}

function getActiveRegion(): Region | null {
  return regions.find((region) => region.id === activeRegionId) ?? null;
}

function renderRegions(): void {
  overlay.innerHTML = "";
  for (const region of regions) {
    const node = document.createElement("div");
    node.className = `selection visible${region.id === activeRegionId ? " active" : ""}`;
    node.dataset.id = String(region.id);
    node.style.left = `${region.x}px`;
    node.style.top = `${region.y}px`;
    node.style.width = `${region.w}px`;
    node.style.height = `${region.h}px`;
    node.innerHTML = `
      <span class="handle nw" data-handle="nw" data-id="${region.id}"></span>
      <span class="handle ne" data-handle="ne" data-id="${region.id}"></span>
      <span class="handle sw" data-handle="sw" data-id="${region.id}"></span>
      <span class="handle se" data-handle="se" data-id="${region.id}"></span>
      <span class="selection-label">Area ${regions.indexOf(region) + 1}</span>
    `;
    overlay.appendChild(node);
  }

  regionList.innerHTML = "";
  regions.forEach((region, index) => {
    const real = getRealVideoRect(region);
    const item = document.createElement("button");
    item.className = `region-item${region.id === activeRegionId ? " active" : ""}`;
    item.type = "button";
    item.textContent = `Area ${index + 1}: x=${real.x}, y=${real.y}, w=${real.w}, h=${real.h}`;
    item.addEventListener("click", () => {
      activeRegionId = region.id;
      renderRegions();
    });
    regionList.appendChild(item);
  });

  if (!regions.length) {
    coordLabel.textContent =
      "Play or seek to a visible frame, then drag boxes on the preview.";
    regionList.innerHTML = '<p class="empty-regions">No areas yet.</p>';
  } else {
    coordLabel.textContent = `${regions.length} repair area${regions.length > 1 ? "s" : ""} selected.`;
  }
  processBtn.disabled = !apiAvailable || !selectedFile || regions.length === 0;
}

function setDefaultBox(): void {
  const box = getVideoDisplayRect();
  const region = clampRect({
    x: box.x + box.w * 0.05,
    y: box.y + box.h * 0.05,
    w: box.w * 0.22,
    h: box.h * 0.13,
  });
  const item = { ...region, id: nextRegionId++ };
  regions.push(item);
  activeRegionId = item.id;
  renderRegions();
}

function updateTime(): void {
  timeline.max = Number.isFinite(video.duration) ? String(video.duration) : "0";
  timeline.value = Number.isFinite(video.currentTime)
    ? String(video.currentTime)
    : "0";
  timeLabel.textContent = `${formatTime(video.currentTime)} / ${formatTime(video.duration)}`;
}

function clearDownload(): void {
  if (outputUrl) {
    URL.revokeObjectURL(outputUrl);
    outputUrl = "";
  }
  downloadLink.hidden = true;
  downloadLink.removeAttribute("href");
}

function loadFile(file: File): void {
  selectedFile = file;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  clearDownload();
  objectUrl = URL.createObjectURL(file);
  video.src = objectUrl;
  video.classList.add("loaded");
  emptyState.hidden = true;
  fileLabel.textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB`;
  regions = [];
  activeRegionId = null;
  setStatus(
    apiAvailable
      ? "Video loaded. Play, pause, then mark the visible area."
      : "Public preview loaded. Processing needs the Bun FFmpeg server.",
    0,
  );
}

function seekBy(seconds: number): void {
  video.currentTime = Math.max(
    0,
    Math.min(video.duration || 0, video.currentTime + seconds),
  );
}

input.addEventListener("change", () => {
  const file = input.files?.[0];
  if (file) loadFile(file);
});

video.addEventListener("loadedmetadata", () => {
  estimatedFps =
    video.duration > 0
      ? Math.max(
          24,
          Math.min(60, Math.round((video.videoWidth / video.videoHeight) * 18)),
        )
      : 30;
  updateTime();
  setDefaultBox();
});

video.addEventListener("timeupdate", updateTime);
video.addEventListener("play", () => {
  playBtn.textContent = "Pause";
});
video.addEventListener("pause", () => {
  playBtn.textContent = "Play";
});

timeline.addEventListener("input", () => {
  video.currentTime = Number(timeline.value);
  updateTime();
});

playBtn.addEventListener("click", () => {
  if (!selectedFile) return;
  if (video.paused) void video.play();
  else video.pause();
});

rewindBtn.addEventListener("click", () => seekBy(-1));
forwardBtn.addEventListener("click", () => seekBy(1));
backFrameBtn.addEventListener("click", () => {
  video.pause();
  seekBy(-1 / estimatedFps);
});
nextFrameBtn.addEventListener("click", () => {
  video.pause();
  seekBy(1 / estimatedFps);
});

videoWrap.addEventListener("dragover", (event) => {
  event.preventDefault();
  videoWrap.classList.add("dragging-file");
});
videoWrap.addEventListener("dragleave", () => {
  videoWrap.classList.remove("dragging-file");
});
videoWrap.addEventListener("drop", (event) => {
  event.preventDefault();
  videoWrap.classList.remove("dragging-file");
  const file = event.dataTransfer?.files?.[0];
  if (file?.type.startsWith("video/")) loadFile(file);
});

overlay.addEventListener("pointerdown", (event) => {
  if (!selectedFile) return;
  const target = event.target as HTMLElement;
  const handle = target.dataset.handle as DragMode;
  const selectionNode = target.closest<HTMLElement>(".selection");
  const regionId = Number(target.dataset.id ?? selectionNode?.dataset.id);
  if (
    Number.isFinite(regionId) &&
    regions.some((region) => region.id === regionId)
  ) {
    activeRegionId = regionId;
  }
  dragMode = handle || (selectionNode ? "move" : "create");
  dragStart = screenToStage(event);
  regionStart = getActiveRegion() ? { ...getActiveRegion()! } : null;
  if (dragMode === "create") {
    const created = {
      x: dragStart.x,
      y: dragStart.y,
      w: 1,
      h: 1,
      id: nextRegionId++,
    };
    regions.push(created);
    activeRegionId = created.id;
    regionStart = { ...created };
  }
  overlay.setPointerCapture(event.pointerId);
  renderRegions();
});

overlay.addEventListener("pointermove", (event) => {
  if (!dragMode) return;
  const point = screenToStage(event);
  const dx = point.x - dragStart.x;
  const dy = point.y - dragStart.y;

  const active = getActiveRegion();
  if (!active) return;

  let next: Rect | null = null;
  if (dragMode === "create") {
    next = clampRect({
      x: Math.min(dragStart.x, point.x),
      y: Math.min(dragStart.y, point.y),
      w: Math.abs(dx),
      h: Math.abs(dy),
    });
  } else if (dragMode === "move" && regionStart) {
    next = clampRect({
      ...regionStart,
      x: regionStart.x + dx,
      y: regionStart.y + dy,
    });
  } else if (regionStart) {
    const resized = { ...regionStart };
    if (dragMode.includes("n")) {
      resized.y += dy;
      resized.h -= dy;
    }
    if (dragMode.includes("s")) resized.h += dy;
    if (dragMode.includes("w")) {
      resized.x += dx;
      resized.w -= dx;
    }
    if (dragMode.includes("e")) resized.w += dx;
    next = clampRect(resized);
  }
  if (next) {
    Object.assign(active, next);
  }
  renderRegions();
});

overlay.addEventListener("pointerup", () => {
  regions = regions.filter((region) => region.w >= 16 && region.h >= 16);
  if (
    activeRegionId !== null &&
    !regions.some((region) => region.id === activeRegionId)
  ) {
    activeRegionId = regions.at(-1)?.id ?? null;
  }
  dragMode = null;
  regionStart = null;
  renderRegions();
});
overlay.addEventListener("pointercancel", () => {
  dragMode = null;
  regionStart = null;
});

centerBoxBtn.addEventListener("click", setDefaultBox);
deleteBoxBtn.addEventListener("click", () => {
  if (activeRegionId === null) return;
  regions = regions.filter((region) => region.id !== activeRegionId);
  activeRegionId = regions.at(-1)?.id ?? null;
  renderRegions();
});
clearBoxBtn.addEventListener("click", () => {
  regions = [];
  activeRegionId = null;
  renderRegions();
});
resetBtn.addEventListener("click", () => {
  regions = [];
  activeRegionId = null;
  clearDownload();
  setStatus(
    selectedFile ? "Reset. Mark a new repair box." : "Waiting for video",
    0,
  );
  renderRegions();
});
cancelBtn.addEventListener("click", () => {
  if (!activeJobId) return;
  cancelBtn.disabled = true;
  setStatus("Cancelling...", 0);
  void fetch(apiBase + "/api/jobs/" + activeJobId, { method: "DELETE" })
    .catch(() => setStatus("Could not cancel the job. It may already be complete.", 0))
    .finally(() => {
      cancelBtn.disabled = false;
    });
});

window.addEventListener("resize", renderRegions);

processBtn.addEventListener("click", async () => {
  if (!selectedFile || !regions.length) return;
  const realRegions = regions.map(getRealVideoRect);
  const form = new FormData();
  form.append("video", selectedFile);
  form.append("rects", JSON.stringify(realRegions));
  form.append("crf", crfInput.value);
  form.append("preset", presetInput.value);
  form.append("enhance", enhanceInput.checked ? "1" : "0");
  form.append("scale", scaleInput.value);
  form.append("sharpness", sharpnessInput.value);
  form.append("denoise", denoiseInput.checked ? "1" : "0");

  processBtn.disabled = true;
  clearDownload();
  setStatus(
    enhanceInput.checked
      ? "Preparing repair and enhance job..."
      : "Preparing local job...",
    8,
  );
  try {
    const blob = await submitAndWaitForJob(form);
    outputUrl = URL.createObjectURL(blob);
    const stem = selectedFile.name.replace(/\.[^.]+$/, "");
    downloadLink.href = outputUrl;
    downloadLink.download = `${stem}_cleaned.mp4`;
    downloadLink.hidden = false;
    setStatus("Done. Download the MP4.", 100);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Processing failed.";
    setStatus(message, 0);
  } finally {
    processBtn.disabled = false;
  }
});

type JobStatusResponse = {
  id: string;
  state: "queued" | "processing" | "completed" | "failed" | "cancelled";
  progress: number;
  message: string;
  error?: string;
  downloadUrl?: string;
};

function waitFor(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function submitAndWaitForJob(form: FormData): Promise<Blob> {
  const response = await fetch(apiBase + "/api/jobs", { method: "POST", body: form });
  if (!response.ok) {
    throw new Error(await response.text());
  }
  const created = (await response.json()) as JobStatusResponse;
  activeJobId = created.id;
  cancelBtn.hidden = false;
  try {
    while (true) {
      const statusResponse = await fetch(apiBase + "/api/jobs/" + created.id, { cache: "no-store" });
      if (!statusResponse.ok) throw new Error(await statusResponse.text());
      const status = (await statusResponse.json()) as JobStatusResponse;
      setStatus(status.message, status.progress);
      if (status.state === "completed" && status.downloadUrl) {
        const downloadResponse = await fetch(apiBase + status.downloadUrl);
        if (!downloadResponse.ok) throw new Error(await downloadResponse.text());
        return await downloadResponse.blob();
      }
      if (status.state === "failed" || status.state === "cancelled") {
        throw new Error(status.error || status.message);
      }
      await waitFor(1200);
    }
  } finally {
    activeJobId = null;
    cancelBtn.hidden = true;
  }
}

async function checkApiAvailability(): Promise<void> {
  try {
    const response = await fetch(`${apiBase}/api/health`, {
      cache: "no-store",
    });
    apiAvailable = response.ok;
  } catch {
    apiAvailable = false;
  }

  setStatus(
    apiAvailable
      ? "Waiting for video"
      : "Public preview mode. Exports need the local Bun FFmpeg server.",
    0,
  );
  renderRegions();
}

void checkApiAvailability();
