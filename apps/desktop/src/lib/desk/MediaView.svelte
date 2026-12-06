<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import type { Doc } from "./types";
  import { readDocBlob, readDocBytes } from "./storage";
  import { addGeneratedDoc, deskMetrics, openDoc } from "./state";
  import { downloadOriginal } from "./files";
  import { formatBytes } from "./labels";
  import { showToast } from "./ui";
  import {
    cancelMediaOperation,
    convertMedia,
    editMedia,
    extractAudio,
    extractFrame,
    extractWaveformAudio,
    makeFilmstrip,
    makeProxy,
    trimMedia,
    type MediaEdit,
  } from "./mediaCore";

  export let doc: Doc;

  const AUDIO = new Set(["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma"]);
  const IS_AUDIO = AUDIO.has(doc.ext);

  let url = "";
  let loading = true;
  let error = "";
  let previewError = false;
  let busy = "";
  let status = "";
  let progress = 0;
  let duration = 0;
  let width = 0;
  let height = 0;
  let trimStart = 0;
  let trimEnd = 0;
  let trimFormat: "source" | "mp4" | "webm" | "m4a" | "mp3" | "wav" = "source";
  let audioFormat: "m4a" | "mp3" | "wav" = "m4a";
  let frameTime = 0;
  let convertFormat: "mp4" | "webm" | "mp3" | "wav" | "gif" = IS_AUDIO ? "mp3" : "mp4";
  let resizedWidth = 0;
  let resizedHeight = 0;
  let resizePreserve = true;
  let rotateQuarter = 1;
  let rotateFlipH = false;
  let rotateFlipV = false;
  let speedFactor = 1.5;
  let compressQuality: "smaller" | "balanced" | "better" = "balanced";
  let compressMaxHeight = 720;
  let cropX = 0;
  let cropY = 0;
  let cropW = 0;
  let cropH = 0;
  let proxyTried = false;
  let proxyLoading = false;
  let waveform: number[] = [];
  let waveformLoading = false;
  let filmstripUrl = "";
  let filmstripLoading = false;
  let waveformCanvas: HTMLCanvasElement | undefined;

  function mimeFor(ext: string): string {
    const values: Record<string, string> = {
      mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac",
      m4a: "audio/mp4", aac: "audio/aac", opus: "audio/ogg", aiff: "audio/aiff",
      wma: "audio/x-ms-wma", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
      avi: "video/x-msvideo", mkv: "video/x-matroska", m4v: "video/mp4", wmv: "video/x-ms-wmv",
      flv: "video/x-flv", mpeg: "video/mpeg", mpg: "video/mpeg",
    };
    return values[ext] ?? "application/octet-stream";
  }

  function durationLabel(value: number): string {
    if (!Number.isFinite(value) || value <= 0) return "—";
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const seconds = (value % 60).toFixed(2).padStart(5, "0");
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
  }

  function loadedMetadata(event: Event) {
    const element = event.currentTarget as HTMLVideoElement | HTMLAudioElement;
    duration = Number.isFinite(element.duration) ? element.duration : 0;
    trimEnd = duration;
    frameTime = Math.min(1, duration / 2);
    if (element instanceof HTMLVideoElement) {
      width = element.videoWidth;
      height = element.videoHeight;
      resizedWidth = width;
      resizedHeight = height;
      cropW = width;
      cropH = height;
    }
    previewError = false;
    void loadWaveform();
    if (!IS_AUDIO) void loadFilmstrip();
  }

  function drawWaveform() {
    if (!waveformCanvas || !waveform.length) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssWidth = waveformCanvas.clientWidth || 480;
    const cssHeight = 56;
    waveformCanvas.width = Math.round(cssWidth * dpr);
    waveformCanvas.height = Math.round(cssHeight * dpr);
    const context = waveformCanvas.getContext("2d");
    if (!context) return;
    context.scale(dpr, dpr);
    context.clearRect(0, 0, cssWidth, cssHeight);
    context.fillStyle = "rgba(128, 138, 146, 0.65)";
    const barWidth = Math.max(1, cssWidth / waveform.length - 1);
    waveform.forEach((peak, index) => {
      const height = Math.max(1, peak * (cssHeight - 6));
      const x = index * (cssWidth / waveform.length);
      context.fillRect(x, (cssHeight - height) / 2, barWidth, height);
    });
  }

  async function loadWaveform() {
    if (waveform.length || waveformLoading) return;
    waveformLoading = true;
    try {
      const bytes = await readDocBytes(doc);
      const audio = IS_AUDIO ? bytes : await extractWaveformAudio(bytes, doc.ext);
      const context = new AudioContext();
      try {
        const buffer = await context.decodeAudioData(audio.slice().buffer as ArrayBuffer);
        const data = buffer.getChannelData(0);
        const buckets = 220;
        const step = Math.max(1, Math.floor(data.length / buckets));
        const peaks: number[] = [];
        for (let bucket = 0; bucket < buckets; bucket += 1) {
          let peak = 0;
          const start = bucket * step;
          for (let index = start; index < Math.min(data.length, start + step); index += 1) {
            peak = Math.max(peak, Math.abs(data[index]));
          }
          peaks.push(peak);
        }
        waveform = peaks;
        await tick();
        drawWaveform();
      } finally {
        await context.close().catch(() => undefined);
      }
    } catch {
      waveform = [];
    } finally {
      waveformLoading = false;
    }
  }

  async function loadFilmstrip() {
    if (filmstripUrl || filmstripLoading) return;
    filmstripLoading = true;
    try {
      const bytes = await readDocBytes(doc);
      const fps = duration > 0 && duration < 5 ? 5 : 1;
      const png = await makeFilmstrip(bytes, doc.ext, fps);
      filmstripUrl = URL.createObjectURL(new Blob([png.slice().buffer as ArrayBuffer], { type: "image/png" }));
    } catch {
      filmstripUrl = "";
    } finally {
      filmstripLoading = false;
    }
  }

  async function retryWithProxy() {
    if (proxyTried || proxyLoading || IS_AUDIO) return;
    proxyTried = true;
    proxyLoading = true;
    status = "Preparing a browser proxy…";
    try {
      const bytes = await readDocBytes(doc);
      const proxy = await makeProxy(bytes, doc.ext);
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(new Blob([proxy.slice().buffer as ArrayBuffer], { type: "video/mp4" }));
      previewError = false;
      status = "";
    } catch {
      previewError = true;
      status = "";
    } finally {
      proxyLoading = false;
    }
  }

  function runEdit(edit: MediaEdit, suffix: string) {
    void withOperation("Applying edit", async (bytes, onProgress) => {
      const output = await editMedia(bytes, doc.ext, { ...edit, audioOnly: IS_AUDIO }, onProgress);
      const base = doc.name.replace(/\.[^.]+$/, "");
      return { bytes: output, name: `${base}-${suffix}.${doc.ext}`, kind: "media" as const, ext: doc.ext };
    });
  }

  function resizeMedia() {
    if (!width || !height) return;
    let targetWidth = Math.max(1, Math.round(resizedWidth || width));
    let targetHeight = Math.max(1, Math.round(resizedHeight || height));
    if (resizePreserve) {
      const scale = Math.min(targetWidth / width, targetHeight / height);
      targetWidth = Math.max(1, Math.round(width * scale));
      targetHeight = Math.max(1, Math.round(height * scale));
    }
    resizedWidth = targetWidth;
    resizedHeight = targetHeight;
    runEdit({ kind: "resize", width: targetWidth, height: targetHeight }, `resized-${targetWidth}x${targetHeight}`);
  }

  function rotateMedia() {
    runEdit({
      kind: "rotate",
      quarterTurns: rotateQuarter,
      flipHorizontal: rotateFlipH,
      flipVertical: rotateFlipV,
    }, "rotated");
  }

  function speedMedia() {
    runEdit({ kind: "speed", factor: Math.min(4, Math.max(0.25, Number(speedFactor) || 1)) }, `speed-${speedFactor}x`);
  }

  function compressMedia() {
    runEdit({
      kind: "compress",
      quality: compressQuality,
      maxHeight: IS_AUDIO ? null : Math.max(0, Math.round(compressMaxHeight)),
      audioBitrate: 128,
    }, "compressed");
  }

  function cropMedia() {
    if (!width || !height) return;
    const x = Math.max(0, Math.round(cropX));
    const y = Math.max(0, Math.round(cropY));
    const w = Math.max(1, Math.round(cropW));
    const h = Math.max(1, Math.round(cropH));
    if (x + w > width || y + h > height) {
      showToast("Choose a crop inside the video.");
      return;
    }
    runEdit({ kind: "crop", x, y, width: w, height: h }, `cropped-${w}x${h}`);
  }

  function cancelOperation() {
    cancelMediaOperation();
    status = "Cancelling…";
    busy = "";
    progress = 0;
  }

  async function withOperation(
    label: string,
    operation: (bytes: Uint8Array, onProgress: (value: number) => void) => Promise<{ bytes: Uint8Array; name: string; kind: "image" | "media"; ext: string }>,
  ) {
    if (busy) return;
    busy = label;
    progress = 0;
    status = `Preparing ${label.toLowerCase()}…`;
    try {
      const bytes = await readDocBytes(doc);
      const result = await operation(bytes, (value) => {
        progress = value;
        status = `${label} ${Math.round(value * 100)}%`;
      });
      const blob = new Blob([result.bytes.slice().buffer as ArrayBuffer], { type: mimeFor(result.ext) });
      const next = await addGeneratedDoc(result.name, blob, result.kind, result.ext);
      const { w, h } = get(deskMetrics);
      openDoc(next.id, w, h);
      status = "";
      showToast(`Saved ${next.name}. The original is unchanged.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : `The ${label.toLowerCase()} failed.`;
      status = message;
      showToast(message);
    } finally {
      busy = "";
      progress = 0;
    }
  }

  function trim() {
    if (!Number.isFinite(trimStart) || !Number.isFinite(trimEnd) || trimStart < 0 || trimEnd <= trimStart) {
      showToast("Choose an end time after the start time.");
      return;
    }
    void withOperation("Trimming", async (bytes, onProgress) => {
      const result = await trimMedia(bytes, doc.ext, trimStart, trimEnd, trimFormat, onProgress);
      const base = doc.name.replace(/\.[^.]+$/, "");
      return {
        bytes: result.bytes,
        name: `${base}-trimmed.${result.extension}`,
        kind: "media" as const,
        ext: result.extension,
      };
    });
  }

  function extractAudioTrack() {
    void withOperation("Extracting audio", async (bytes) => {
      const output = await extractAudio(bytes, doc.ext, audioFormat);
      const base = doc.name.replace(/\.[^.]+$/, "");
      return { bytes: output, name: `${base}-audio.${audioFormat}`, kind: "media" as const, ext: audioFormat };
    });
  }

  function captureFrame() {
    void withOperation("Extracting frame", async (bytes) => {
      const output = await extractFrame(bytes, doc.ext, frameTime);
      const base = doc.name.replace(/\.[^.]+$/, "");
      return { bytes: output, name: `${base}-frame.png`, kind: "image" as const, ext: "png" };
    });
  }

  function convert() {
    void withOperation("Converting", async (bytes) => {
      const output = await convertMedia(bytes, doc.ext, convertFormat);
      const base = doc.name.replace(/\.[^.]+$/, "");
      return { bytes: output, name: `${base}-converted.${convertFormat}`, kind: "media" as const, ext: convertFormat };
    });
  }

  onMount(async () => {
    try {
      const blob = await readDocBlob(doc);
      if (!blob) throw new Error("This media file could not be read.");
      const typed = blob.slice(0, blob.size, mimeFor(doc.ext));
      url = URL.createObjectURL(typed);
    } catch (err) {
      error = err instanceof Error ? err.message : "This media file could not be read.";
    } finally {
      loading = false;
    }
  });

  onDestroy(() => {
    if (url) URL.revokeObjectURL(url);
    if (filmstripUrl) URL.revokeObjectURL(filmstripUrl);
  });
</script>

<div class="desk-media">
  <aside class="desk-media-rail">
    <p class="desk-rail-title">Media</p>
    <dl class="desk-facts">
      <div><dt>Format</dt><dd>{doc.ext.toUpperCase()}</dd></div>
      <div><dt>Size</dt><dd>{formatBytes(doc.size)}</dd></div>
      <div><dt>Duration</dt><dd>{durationLabel(duration)}</dd></div>
      {#if width && height}<div><dt>Dimensions</dt><dd>{width} × {height}</dd></div>{/if}
    </dl>

    <p class="desk-rail-title tools">Tools</p>
    <button type="button" class="desk-rail-tool" onclick={() => void downloadOriginal(doc)}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-export"></use></svg>Save a copy
    </button>

    <p class="media-section">Trim</p>
    <div class="media-row">
      <label>Start <input type="number" min="0" step="0.1" bind:value={trimStart} /></label>
      <label>End <input type="number" min="0" step="0.1" bind:value={trimEnd} /></label>
    </div>
    <label class="media-field">Output
      <select bind:value={trimFormat}>
        <option value="source">Same as source</option>
        <option value="mp4">MP4</option>
        <option value="webm">WebM</option>
        <option value="m4a">M4A</option>
        <option value="mp3">MP3</option>
        <option value="wav">WAV</option>
      </select>
    </label>
    <button type="button" class="btn-primary media-action" onclick={trim} disabled={!!busy}>
      {busy === "Trimming" ? "Trimming…" : "Trim a copy"}
    </button>

    {#if !IS_AUDIO}
      <p class="media-section">Resize</p>
      <div class="media-row">
        <label>Width <input type="number" min="1" bind:value={resizedWidth} /></label>
        <label>Height <input type="number" min="1" bind:value={resizedHeight} /></label>
      </div>
      <label class="media-check"><input type="checkbox" bind:checked={resizePreserve} /> Keep proportions</label>
      <button type="button" class="btn-outline media-action" onclick={resizeMedia} disabled={!!busy}>
        {busy === "Applying edit" ? "Resizing…" : "Resize a copy"}
      </button>

      <p class="media-section">Crop</p>
      <div class="media-row">
        <label>X <input type="number" min="0" bind:value={cropX} /></label>
        <label>Y <input type="number" min="0" bind:value={cropY} /></label>
      </div>
      <div class="media-row">
        <label>Width <input type="number" min="1" bind:value={cropW} /></label>
        <label>Height <input type="number" min="1" bind:value={cropH} /></label>
      </div>
      <button type="button" class="btn-outline media-action" onclick={cropMedia} disabled={!!busy}>
        {busy === "Applying edit" ? "Cropping…" : "Crop a copy"}
      </button>

      <p class="media-section">Rotate / flip</p>
      <label class="media-field">Rotation
        <select bind:value={rotateQuarter}>
          <option value={1}>90° clockwise</option>
          <option value={2}>180°</option>
          <option value={3}>90° counter-clockwise</option>
          <option value={0}>None</option>
        </select>
      </label>
      <label class="media-check"><input type="checkbox" bind:checked={rotateFlipH} /> Flip horizontal</label>
      <label class="media-check"><input type="checkbox" bind:checked={rotateFlipV} /> Flip vertical</label>
      <button type="button" class="btn-outline media-action" onclick={rotateMedia} disabled={!!busy}>
        {busy === "Applying edit" ? "Rotating…" : "Rotate a copy"}
      </button>
    {/if}

    <p class="media-section">Speed</p>
    <label class="media-field">Playback speed
      <select bind:value={speedFactor}>
        <option value={0.5}>0.5×</option>
        <option value={0.75}>0.75×</option>
        <option value={1.25}>1.25×</option>
        <option value={1.5}>1.5×</option>
        <option value={2}>2×</option>
      </select>
    </label>
    <button type="button" class="btn-outline media-action" onclick={speedMedia} disabled={!!busy}>
      {busy === "Applying edit" ? "Changing speed…" : "Change speed"}
    </button>

    <p class="media-section">Compress</p>
    <label class="media-field">Quality
      <select bind:value={compressQuality}>
        <option value="smaller">Smaller file</option>
        <option value="balanced">Balanced</option>
        <option value="better">Better quality</option>
      </select>
    </label>
    {#if !IS_AUDIO}
      <label class="media-field">Maximum height <input type="number" min="0" step="2" bind:value={compressMaxHeight} /></label>
    {/if}
    <button type="button" class="btn-outline media-action" onclick={compressMedia} disabled={!!busy}>
      {busy === "Applying edit" ? "Compressing…" : "Compress a copy"}
    </button>

    {#if busy}
      <button type="button" class="btn-outline media-action" onclick={cancelOperation}>Cancel</button>
    {/if}

    {#if !IS_AUDIO}
      <p class="media-section">Frame</p>
      <label class="media-field">Time (seconds)
        <input type="number" min="0" step="0.1" bind:value={frameTime} />
      </label>
      <button type="button" class="btn-outline media-action" onclick={captureFrame} disabled={!!busy}>
        {busy === "Extracting frame" ? "Extracting…" : "Save a frame"}
      </button>
    {/if}

    <p class="media-section">Extract audio</p>
    <label class="media-field">Format
      <select bind:value={audioFormat}>
        <option value="m4a">M4A</option>
        <option value="mp3">MP3</option>
        <option value="wav">WAV</option>
      </select>
    </label>
    <button type="button" class="btn-outline media-action" onclick={extractAudioTrack} disabled={!!busy}>
      {busy === "Extracting audio" ? "Extracting…" : "Extract audio"}
    </button>

    <p class="media-section">Convert</p>
    <label class="media-field">Format
      <select bind:value={convertFormat}>
        <option value="mp4">MP4</option>
        <option value="webm">WebM</option>
        <option value="mp3">MP3</option>
        <option value="wav">WAV</option>
        <option value="gif">GIF</option>
      </select>
    </label>
    <button type="button" class="btn-outline media-action" onclick={convert} disabled={!!busy}>
      {busy === "Converting" ? "Converting…" : "Convert a copy"}
    </button>

    <p class="rail-note">All processing happens on this device.</p>
  </aside>

  <section class="desk-media-stage">
    {#if loading}
      <p class="desk-empty">Reading the media…</p>
    {:else if error}
      <p class="desk-empty">{error}</p>
    {:else if IS_AUDIO}
      <div class="media-audio">
        <svg aria-hidden="true" class="media-audio-icon" viewBox="0 0 256 256"><use href="#i-file-audio"></use></svg>
        <audio controls src={url} onloadedmetadata={loadedMetadata} onerror={() => (previewError = true)}></audio>
        {#if previewError}<p class="media-note">Preview is not available in this browser. Trimming and conversion still work.</p>{/if}
      </div>
    {:else}
      <div class="media-video">
        <!-- svelte-ignore a11y_media_has_caption -->
        <!-- svelte-ignore a11y_media_has_caption -->
        <video controls playsinline src={url} onloadedmetadata={loadedMetadata} onerror={() => void retryWithProxy()}></video>
        {#if previewError}<p class="media-note">Preview is not available in this browser. Trimming and conversion still work.</p>{/if}
        {#if filmstripUrl}
          <div class="media-filmstrip" role="img" aria-label="Video filmstrip">
            <img src={filmstripUrl} alt="" />
          </div>
        {/if}
      </div>
    {/if}
    {#if waveform.length}
      <div class="media-waveform-wrap" role="img" aria-label="Audio waveform">
        <canvas bind:this={waveformCanvas} class="media-waveform" aria-hidden="true"></canvas>
      </div>
    {/if}
    {#if status}
      <p class="media-status" role="status" aria-live="polite">{status}</p>
    {/if}
  </section>
</div>

<footer class="desk-window-footer">
  <span>{durationLabel(duration)}</span>
  {#if width && height}<span>{width} × {height}</span>{/if}
  <span>{formatBytes(doc.size)}</span>
  <span>{doc.ext.toUpperCase()}</span>
  <span class="desk-footer-right">{busy ? "Working…" : "Local only"}</span>
</footer>

<style>
  .desk-media {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .desk-media-rail {
    width: 242px;
    flex: none;
    overflow: auto;
    padding: 12px 10px;
    background: var(--bg-surface);
    border-right: 1px solid var(--border-subtle);
  }
  .desk-media-stage {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 20px;
    overflow: auto;
    background: var(--bg-canvas);
  }
  .media-video { width: 100%; max-height: 100%; display: flex; justify-content: center; }
  .media-video video {
    max-width: 100%;
    max-height: calc(100vh - 220px);
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    background: #000;
  }
  .media-audio { display: flex; flex-direction: column; align-items: center; gap: 16px; }
  .media-audio audio { width: min(560px, 80vw); }
  .media-audio-icon { width: 72px; height: 72px; color: var(--text-secondary); }
  .media-note { max-width: 420px; margin: 0; color: var(--text-secondary); font-size: 12px; text-align: center; }
  .media-status { margin: 0; color: var(--text-secondary); font-size: 12px; }
  .media-section { margin: 14px 0 6px; font-size: 11px; font-weight: 600; letter-spacing: 0.03em; text-transform: uppercase; color: var(--text-secondary); }
  .media-row { display: flex; gap: 8px; }
  .media-row label, .media-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; font-size: 11px; color: var(--text-secondary); }
  .media-row label { flex: 1; }
  .media-row input, .media-field input, .media-field select {
    width: 100%;
    height: 30px;
    padding: 0 7px;
    border: 1px solid var(--control-border);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
  }
  .media-check { display: flex; align-items: center; gap: 6px; margin: 0 0 6px; color: var(--text-secondary); font-size: 11px; }
  .media-action { width: 100%; height: 32px; margin-bottom: 4px; font-size: 12px; }
  .media-filmstrip { width: 100%; max-width: 720px; overflow: hidden; border: 1px solid var(--border-subtle); border-radius: 4px; }
  .media-filmstrip img { display: block; width: 100%; height: auto; }
  .media-waveform-wrap { width: 100%; max-width: 720px; flex: none; }
  .media-waveform { display: block; width: 100%; height: 56px; }
  .rail-note { margin-top: 16px; color: var(--text-secondary); font-size: 11px; }
  @media (max-width: 860px) {
    .desk-media-rail { width: 200px; }
  }
</style>
