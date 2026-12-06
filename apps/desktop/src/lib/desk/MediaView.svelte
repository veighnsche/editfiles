<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { get } from "svelte/store";
  import type { Doc } from "./types";
  import { readDocBlob, readDocBytes } from "./storage";
  import { addGeneratedDoc, deskMetrics, openDoc } from "./state";
  import { downloadOriginal } from "./files";
  import { formatBytes } from "./labels";
  import { showToast } from "./ui";
  import { convertMedia, extractAudio, extractFrame, trimMedia } from "./mediaCore";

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
    }
    previewError = false;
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
        <video controls playsinline src={url} onloadedmetadata={loadedMetadata} onerror={() => (previewError = true)}></video>
        {#if previewError}<p class="media-note">Preview is not available in this browser. Trimming and conversion still work.</p>{/if}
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
  .media-action { width: 100%; height: 32px; margin-bottom: 4px; font-size: 12px; }
  .rail-note { margin-top: 16px; color: var(--text-secondary); font-size: 11px; }
  @media (max-width: 860px) {
    .desk-media-rail { width: 200px; }
  }
</style>
