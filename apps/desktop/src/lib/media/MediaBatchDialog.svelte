<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import {
    formatBytes,
    formatTimecode,
    type BatchItemResult,
    type BatchOperation,
    type BatchResult,
    type MediaProgress,
    type TrimQuality,
  } from "./media";

  export let currentPath = "";
  export let currentName = "";
  export let onClose: () => void = () => {};
  export let onNotify: (message: string) => void = () => {};

  type BatchKind = "compress" | "resize" | "rotate" | "speed" | "convert";

  let files: Array<{ path: string; name: string }> = [];
  let operation: BatchKind = "compress";
  let destination = "";
  let busy = false;
  let job = "";
  let progress: number | null = null;
  let progressLabel = "";
  let progressIndex = 0;
  let progressTotal = 0;
  let error = "";
  let results: BatchItemResult[] = [];
  let canceled = false;
  let unlisten: (() => void) | undefined;

  let compressQuality: TrimQuality = "balanced";
  let compressMaxHeight: "source" | "1080" | "720" | "480" = "source";
  let compressAudioBitrate = 160;
  let resizeMode: "pixels" | "percent" = "percent";
  let resizeWidth = 1280;
  let resizeHeight = 720;
  let resizePercent = 50;
  let resizePreserve = true;
  let resizeAllowUpscale = false;
  let rotateQuarterTurns = 1;
  let rotateFlipH = false;
  let rotateFlipV = false;
  let speedFactor = 2;
  let convertFormat = "mp4";

  onMount(() => {
    if (currentPath) addPath(currentPath, currentName);
    void listenForProgress();
  });

  onDestroy(() => {
    unlisten?.();
  });

  async function listenForProgress() {
    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen<MediaProgress>("media-progress", (event) => {
        if (!job || event.payload.job !== job) return;
        progress = event.payload.percent;
        progressLabel = event.payload.label ?? "";
        progressIndex = event.payload.index ?? 0;
        progressTotal = event.payload.total ?? 0;
      });
    } catch {
      // Progress events are optional.
    }
  }

  function addPath(path: string, name?: string) {
    if (!path || files.some((file) => file.path === path)) return;
    files = [
      ...files,
      { path, name: name ?? path.split(/[\\/]/).pop() ?? path },
    ];
  }

  async function addFiles() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        multiple: true,
        filters: [
          {
            name: "Media",
            extensions: [
              "mp4", "mov", "webm", "avi", "mkv", "m4v", "wmv", "flv",
              "mpeg", "mpg", "mp3", "wav", "ogg", "flac", "m4a", "aac",
              "opus", "aiff", "wma",
            ],
          },
        ],
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      for (const path of paths) addPath(path);
    } catch {
      onNotify("The file dialog could not open.");
    }
  }

  function removeFile(path: string) {
    files = files.filter((file) => file.path !== path);
  }

  async function chooseDestination() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ directory: true });
      if (typeof selected === "string") destination = selected;
    } catch {
      onNotify("The folder dialog could not open.");
    }
  }

  function buildOperation(): BatchOperation {
    switch (operation) {
      case "compress":
        return {
          kind: "compress",
          quality: compressQuality,
          maxHeight:
            compressMaxHeight === "source"
              ? null
              : Number(compressMaxHeight),
          audioBitrate: compressAudioBitrate,
        };
      case "resize":
        return {
          kind: "resize",
          width: resizeMode === "pixels" ? resizeWidth : null,
          height: resizeMode === "pixels" ? resizeHeight : null,
          percent: resizeMode === "percent" ? resizePercent : null,
          preserveAspect: resizePreserve,
          allowUpscale: resizeAllowUpscale,
        };
      case "rotate":
        return {
          kind: "rotate",
          quarterTurns: rotateQuarterTurns,
          flipHorizontal: rotateFlipH,
          flipVertical: rotateFlipV,
        };
      case "speed":
        return { kind: "speed", factor: speedFactor };
      default:
        return { kind: "convert", format: convertFormat };
    }
  }

  async function startBatch() {
    if (busy || !files.length || !destination) return;
    busy = true;
    error = "";
    results = [];
    canceled = false;
    progress = 0;
    progressLabel = "";
    progressIndex = 0;
    progressTotal = files.length;
    job = globalThis.crypto?.randomUUID?.() ??
      `batch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<BatchResult>("batch_media", {
        job,
        request: {
          sources: files.map((file) => file.path),
          destination,
          operation: buildOperation(),
        },
      });
      results = result.items;
      canceled = result.canceled;
      const written = result.items.filter((item) => !item.error).length;
      onNotify(
        result.canceled
          ? `Batch canceled after ${written} of ${result.items.length} files.`
          : `Batch finished: ${written} of ${result.items.length} files written.`,
      );
    } catch (caught) {
      error =
        typeof caught === "string"
          ? caught
          : "The batch could not be completed.";
      onNotify(error);
    } finally {
      busy = false;
      job = "";
      progress = null;
    }
  }

  function cancelBatch() {
    if (!job) return;
    void (async () => {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("cancel_media_job", { job });
      } catch {
        // The job may already be gone.
      }
    })();
  }

  function overallLabel(): string {
    if (!progressTotal) return progressLabel;
    return progressLabel
      ? `${progressIndex + 1} of ${progressTotal} · ${progressLabel}`
      : `${progressIndex + 1} of ${progressTotal}`;
  }

  function canStart(): boolean {
    return !busy && files.length > 0 && !!destination;
  }
</script>

<div class="batch-scrim" role="presentation">
  <div class="batch-dialog" role="dialog" aria-modal="true" aria-label="Batch media">
    <header class="batch-head">
      <div>
        <h2>Batch media</h2>
        <p>Applies one setting to originals. Writes new files to a folder.</p>
      </div>
      <button type="button" class="iconbtn" aria-label="Close batch" disabled={busy} onclick={onClose}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-close" /></svg>
      </button>
    </header>

    <div class="batch-body">
      <section class="batch-files">
        <div class="batch-section-head">
          <h3>Files</h3>
          <div class="batch-head-actions">
            <button type="button" class="linkbtn" onclick={addFiles} disabled={busy}>Add files…</button>
            <button
              type="button"
              class="linkbtn"
              onclick={() => (files = [])}
              disabled={busy || !files.length}
            >Clear</button>
          </div>
        </div>
        {#if files.length}
          <ul class="batch-list">
            {#each files as file}
              <li>
                <span class="batch-file-name" title={file.path}>{file.name}</span>
                <button type="button" class="remove" aria-label={`Remove ${file.name}`} onclick={() => removeFile(file.path)} disabled={busy}>
                  <svg class="ico" viewBox="0 0 24 24"><use href="#i-close" /></svg>
                </button>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="batch-empty">No files yet. Add at least one media file.</p>
        {/if}
      </section>

      <section class="batch-settings">
        <h3>Operation</h3>
        <div class="batch-ops">
          {#each [
            ["compress", "Compress"],
            ["resize", "Resize"],
            ["rotate", "Rotate"],
            ["speed", "Speed"],
            ["convert", "Convert"],
          ] as [value, label]}
            <button
              type="button"
              class:active={operation === value}
              disabled={busy}
              onclick={() => (operation = value as BatchKind)}
            >{label}</button>
          {/each}
        </div>

        {#if operation === "compress"}
          <div class="two">
            <label class="field"><span>Quality</span>
              <select bind:value={compressQuality} disabled={busy}>
                <option value="smaller">Smaller file</option>
                <option value="balanced">Balanced</option>
                <option value="best">Best quality</option>
              </select>
            </label>
            <label class="field"><span>Max height</span>
              <select bind:value={compressMaxHeight} disabled={busy}>
                <option value="source">Keep original</option>
                <option value="1080">1080p box</option>
                <option value="720">720p box</option>
                <option value="480">480p box</option>
              </select>
            </label>
          </div>
          <label class="field"><span>Audio bitrate</span>
            <select bind:value={compressAudioBitrate} disabled={busy}>
              <option value={128}>128 kbps</option>
              <option value={160}>160 kbps</option>
              <option value={192}>192 kbps</option>
            </select>
          </label>
        {:else if operation === "resize"}
          <div class="segwide">
            <button type="button" class:active={resizeMode === "pixels"} onclick={() => (resizeMode = "pixels")} disabled={busy}>Pixels</button>
            <button type="button" class:active={resizeMode === "percent"} onclick={() => (resizeMode = "percent")} disabled={busy}>Percent</button>
          </div>
          {#if resizeMode === "pixels"}
            <div class="two">
              <label class="field"><span>Width</span><input type="number" min="2" step="2" bind:value={resizeWidth} disabled={busy} /></label>
              <label class="field"><span>Height</span><input type="number" min="2" step="2" bind:value={resizeHeight} disabled={busy} /></label>
            </div>
          {:else}
            <label class="field"><span>Scale (%)</span><input type="number" min="1" max="1000" bind:value={resizePercent} disabled={busy} /></label>
          {/if}
          <label class="checkline"><input type="checkbox" bind:checked={resizePreserve} disabled={busy} />Keep proportions</label>
          <label class="checkline"><input type="checkbox" bind:checked={resizeAllowUpscale} disabled={busy} />Allow upscaling</label>
          <p class="hint">Resize is video-only; audio files are reported as skipped.</p>
        {:else if operation === "rotate"}
          <label class="field"><span>Rotation</span>
            <select bind:value={rotateQuarterTurns} disabled={busy}>
              <option value={1}>90° right</option>
              <option value={3}>90° left</option>
              <option value={2}>180°</option>
              <option value={0}>No quarter turn</option>
            </select>
          </label>
          <label class="checkline"><input type="checkbox" bind:checked={rotateFlipH} disabled={busy} />Flip horizontally</label>
          <label class="checkline"><input type="checkbox" bind:checked={rotateFlipV} disabled={busy} />Flip vertically</label>
          <p class="hint">Rotate is video-only; audio files are reported as skipped.</p>
        {:else if operation === "speed"}
          <label class="field"><span>Speed</span>
            <select bind:value={speedFactor} disabled={busy}>
              <option value={0.25}>0.25×</option>
              <option value={0.5}>0.5×</option>
              <option value={1}>1×</option>
              <option value={1.5}>1.5×</option>
              <option value={2}>2×</option>
              <option value={4}>4×</option>
            </select>
          </label>
          <p class="hint">Pitch is preserved. Video and audio are both supported.</p>
        {:else}
          <label class="field"><span>Format</span>
            <select bind:value={convertFormat} disabled={busy}>
              <option value="mp4">MP4 · H.264</option>
              <option value="webm">WebM · VP9</option>
              <option value="mp3">MP3</option>
              <option value="wav">WAV</option>
            </select>
          </label>
          <p class="hint">Use MP4/WebM for video, MP3/WAV for audio. Mismatched files are reported.</p>
        {/if}

        <h3>Output folder</h3>
        <div class="folder-row">
          <span class="folder-path" title={destination}>{destination || "Choose a folder for the new files"}</span>
          <button type="button" class="linkbtn" onclick={chooseDestination} disabled={busy}>Choose…</button>
        </div>
        <p class="hint">Crop is not available in batch; framing is per file. Originals are never overwritten.</p>
      </section>
    </div>

    {#if busy}
      <div class="batch-progress" role="status" aria-live="polite">
        <div class="batch-progress-line">
          <span>{overallLabel()}</span>
          <b>{progress === null ? "" : `${Math.round(progress)}%`}</b>
          <button type="button" class="linkbtn" onclick={cancelBatch}>Cancel</button>
        </div>
        <div class="batch-bar"><i style:width={`${progress ?? 5}%`}></i></div>
      </div>
    {/if}

    {#if error}<p class="batch-error" role="alert">{error}</p>{/if}

    {#if results.length}
      <div class="batch-results">
        <h3>
          Results
          {#if canceled}<span>Canceled</span>{/if}
        </h3>
        <ul>
          {#each results as item}
            <li class:failed={!!item.error}>
              <span class="result-name" title={item.source}>{item.source.split(/[\\/]/).pop()}</span>
              <span class="result-detail">
                {#if item.error}
                  {item.error}
                {:else}
                  {formatBytes(item.bytes)}
                  {#if item.width && item.height} · {item.width} × {item.height}{/if}
                  {#if item.duration} · {formatTimecode(item.duration)}{/if}
                {/if}
              </span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    <footer class="batch-foot">
      <span>{files.length} file{files.length === 1 ? "" : "s"}</span>
      <span class="spacer"></span>
      <button type="button" class="btn2" onclick={onClose} disabled={busy}>Close</button>
      <button type="button" class="btn2 primary" onclick={startBatch} disabled={!canStart()}>
        {busy ? "Working…" : "Start batch"}
      </button>
    </footer>
  </div>
</div>

<style>
  .batch-scrim {
    position: fixed;
    inset: 0;
    z-index: 80;
    display: grid;
    place-items: center;
    padding: 24px;
    background: var(--scrim);
  }
  .batch-dialog {
    width: min(780px, 94vw);
    max-height: min(760px, 92vh);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-dialog);
    background: var(--bg-surface);
    box-shadow: var(--shadow-float);
    color: var(--text-primary);
  }
  .batch-head {
    flex: none;
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 16px 16px 14px 20px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .batch-head h2 { margin: 0 0 2px; font-size: var(--text-lg); font-weight: 500; }
  .batch-head p { margin: 0; font-size: var(--text-2xs); color: var(--text-secondary); }
  .batch-head .iconbtn { margin-left: auto; }
  .batch-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: grid;
    grid-template-columns: 1fr 1.2fr;
  }
  .batch-files { padding: 16px 18px; border-right: 1px solid var(--border-subtle); }
  .batch-settings { padding: 16px 18px; }
  .batch-section-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
  .batch-section-head h3, .batch-settings h3, .batch-results h3 {
    margin: 0;
    font-size: var(--text-2xs);
    font-weight: 500;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--text-secondary);
  }
  .batch-settings h3 { margin: 14px 0 7px; }
  .batch-settings h3:first-child { margin-top: 0; }
  .batch-head-actions { margin-left: auto; display: flex; gap: 12px; }
  .linkbtn {
    padding: 0;
    border: 0;
    background: none;
    color: var(--action-primary);
    font: inherit;
    font-size: var(--text-2xs);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .linkbtn:disabled { color: var(--text-secondary); cursor: default; }
  .batch-list { list-style: none; margin: 0; padding: 4px; max-height: 330px; overflow: auto; border: 1px solid var(--border-subtle); border-radius: var(--radius-control); }
  .batch-list li { display: flex; align-items: center; gap: 8px; padding: 6px; border-radius: var(--radius-control); }
  .batch-list li:hover { background: var(--bg-subtle); }
  .batch-file-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-2xs); }
  .remove { width: 22px; height: 22px; display: grid; place-items: center; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--text-secondary); cursor: pointer; }
  .remove:hover { background: var(--bg-surface); color: var(--text-primary); }
  .remove .ico { width: 13px; height: 13px; }
  .batch-empty { margin: 0; padding: 18px 8px; font-size: var(--text-2xs); color: var(--text-secondary); }
  .batch-ops { display: flex; flex-wrap: wrap; gap: 4px; }
  .batch-ops button {
    height: 28px;
    padding: 0 8px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-2xs);
    cursor: pointer;
  }
  .batch-ops button:hover { background: var(--bg-subtle); }
  .batch-ops button.active { border-color: var(--action-primary); color: var(--text-primary); background: var(--bg-subtle); font-weight: 500; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .field { display: block; margin: 8px 0; }
  .field > span { display: block; margin-bottom: 4px; font-size: var(--text-2xs); color: var(--text-secondary); }
  .field input, .field select {
    width: 100%; height: 32px; padding: 0 8px;
    border: 1px solid var(--border-strong); border-radius: var(--radius-control);
    background: var(--bg-surface); color: var(--text-primary);
    font: 400 var(--text-xs)/1.4 var(--font-ui); font-variant-numeric: tabular-nums;
  }
  .field select:disabled, .field input:disabled { background: var(--bg-subtle); color: var(--text-secondary); }
  .checkline { display: flex; align-items: center; gap: 7px; margin: 6px 0; font-size: var(--text-2xs); }
  .segwide { display: flex; overflow: hidden; border: 1px solid var(--border-strong); border-radius: var(--radius-control); }
  .segwide button { flex: 1; height: 28px; border: 0; border-right: 1px solid var(--border-subtle); background: transparent; color: var(--text-secondary); font: inherit; font-size: var(--text-2xs); cursor: pointer; }
  .segwide button:last-child { border-right: 0; }
  .segwide button.active { background: var(--bg-subtle); color: var(--text-primary); font-weight: 500; }
  .hint { margin: 8px 0 0; font-size: 9px; line-height: 1.5; color: var(--text-secondary); }
  .folder-row { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 4px 8px; border: 1px solid var(--border-subtle); border-radius: var(--radius-control); background: var(--bg-subtle); }
  .folder-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-2xs); color: var(--text-secondary); }
  .batch-progress { flex: none; padding: 8px 18px; border-top: 1px solid var(--border-subtle); }
  .batch-progress-line { display: flex; align-items: center; gap: 8px; font-size: var(--text-2xs); color: var(--text-secondary); }
  .batch-progress-line b { color: var(--text-primary); font-variant-numeric: tabular-nums; }
  .batch-progress-line .linkbtn { margin-left: auto; }
  .batch-bar { height: 4px; margin-top: 6px; overflow: hidden; border-radius: 2px; background: var(--border-subtle); }
  .batch-bar i { display: block; height: 100%; background: var(--action-primary); transition: width 120ms linear; }
  .batch-error { margin: 0; padding: 8px 18px; border-top: 1px solid var(--border-subtle); color: var(--file-pdf); font-size: var(--text-2xs); }
  .batch-results { flex: none; max-height: 180px; overflow: auto; padding: 10px 18px; border-top: 1px solid var(--border-subtle); }
  .batch-results h3 { display: flex; gap: 8px; margin-bottom: 6px; }
  .batch-results h3 span { color: var(--file-pdf); }
  .batch-results ul { list-style: none; margin: 0; padding: 0; }
  .batch-results li { display: flex; gap: 10px; padding: 4px 0; font-size: var(--text-2xs); }
  .batch-results li.failed { color: var(--file-pdf); }
  .result-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .result-detail { color: var(--text-secondary); text-align: right; }
  .batch-foot { flex: none; display: flex; align-items: center; gap: 8px; padding: 10px 18px; border-top: 1px solid var(--border-subtle); background: var(--bg-surface); font-size: var(--text-2xs); color: var(--text-secondary); }
  .spacer { flex: 1; }
  .btn2 { height: 32px; padding: 0 12px; border: 1px solid var(--border-strong); border-radius: var(--radius-control); background: var(--bg-surface); color: var(--text-primary); font: inherit; font-size: var(--text-xs); cursor: pointer; }
  .btn2:hover:not(:disabled) { background: var(--bg-subtle); }
  .btn2.primary { border-color: var(--action-primary); background: var(--action-primary); color: var(--text-on-action); font-weight: 500; }
  .btn2.primary:hover:not(:disabled) { background: var(--action-primary-hover); border-color: var(--action-primary-hover); }
  .btn2:disabled { opacity: 0.45; cursor: default; }
  @media (max-width: 760px) {
    .batch-body { grid-template-columns: 1fr; }
    .batch-files { border-right: 0; border-bottom: 1px solid var(--border-subtle); }
  }
</style>
