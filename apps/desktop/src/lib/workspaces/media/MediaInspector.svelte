<script lang="ts">
  import { ACTIONS } from "../../vocabulary.ts";
  import {
    clamp,
    estimateOutputBytes,
    formatBytes,
    formatTimecode,
    parseTimecode,
    type CropRect,
    type HistoryEntry,
    type MediaEdit,
    type MediaInfo,
    type MediaTool,
    type TrimQuality,
    type TrimResult,
    type TrimSettings,
  } from "../../media/media";

  export let info: MediaInfo | null = null;
  export let activeTool: MediaTool = "trim";
  export let cropRect: CropRect = { x: 0, y: 0, width: 1, height: 1 };
  export let cropAspect: number | null = null;
  export let lastCompress: { before: number; after: number } | null = null;
  export let playhead = 0;
  export let inPoint = 0;
  export let outPoint = 0;
  export let duration = 0;
  export let settings: TrimSettings;
  export let busy = false;
  export let progress: number | null = null;
  export let error = "";
  export let lastExport: TrimResult | null = null;
  export let history: HistoryEntry[] = [];
  export let canUndo = false;
  export let canRedo = false;
  export let workingCopyCount = 0;
  export let workingCacheBytes = 0;
  export let onResetOriginal: () => void = () => {};

  export let onSettings: (patch: Partial<TrimSettings>) => void = () => {};
  export let onRange: (which: "in" | "out", value: number, commit: boolean) => void = () => {};
  export let onEdit: (edit: MediaEdit) => void = () => {};
  export let onCropRect: (rect: CropRect) => void = () => {};
  export let onCropAspect: (aspect: number | null) => void = () => {};
  export let onExport: () => void = () => {};
  export let onFrame: (format?: "png" | "jpg") => void = () => {};
  export let undoText = "Undo";
  export let redoText = "Redo";
  /** True when In/Out mark less than the whole file; extracts then use the range. */
  export let hasRange = false;
  export let onGif: () => void = () => {};
  export let onExtractAudio: (format: string) => void = () => {};
  export let onConvert: (format: string) => void = () => {};
  export let onCancel: () => void = () => {};
  export let onUndo: () => void = () => {};
  export let onRedo: () => void = () => {};
  export let onResetRange: () => void = () => {};
  export let onClose: () => void = () => {};

  let editingIn = false;
  let editingOut = false;
  let inText = formatTimecode(inPoint);
  let outText = formatTimecode(outPoint);
  let audioFormat = "m4a";
  let frameFormat: "png" | "jpg" = "png";
  let convertFormat = "mp4";
  let cropX = 0;
  let cropY = 0;
  let cropW = 1;
  let cropH = 1;
  let cropEditing = false;
  let resizeMode: "pixels" | "percent" = "pixels";
  let resizeWidth = 0;
  let resizeHeight = 0;
  let resizePercent = 100;
  let resizePreserve = true;
  let resizeAllowUpscale = false;
  let rotateQuarterTurns = 1;
  let rotateFlipH = false;
  let rotateFlipV = false;
  let speedFactor = 2;
  let compressQuality: TrimQuality = "balanced";
  let compressMaxHeight: "source" | "1080" | "720" | "480" = "source";
  let compressAudioBitrate = 160;
  let lastSizeKey = "";

  $: if (!editingIn) inText = formatTimecode(inPoint);
  $: if (!editingOut) outText = formatTimecode(outPoint);
  $: if (info) {
    convertFormat = info.video ? "mp4" : "mp3";
    audioFormat = info.video ? "m4a" : "mp3";
    const sizeKey = `${info.width}x${info.height}`;
    if (sizeKey !== lastSizeKey) {
      lastSizeKey = sizeKey;
      resizeWidth = info.width;
      resizeHeight = info.height;
      cropW = info.width;
      cropH = info.height;
    }
  }
  $: if (info && !cropEditing) {
    cropX = Math.round(cropRect.x * info.width);
    cropY = Math.round(cropRect.y * info.height);
    cropW = Math.round(cropRect.width * info.width);
    cropH = Math.round(cropRect.height * info.height);
  }
  $: selectionDuration = Math.max(0, outPoint - inPoint);
  $: fastCopy = settings.mode === "copy";
  $: exportEstimate = info
    ? estimateOutputBytes({
        info,
        seconds: selectionDuration,
        mode: settings.mode,
        format: settings.format,
        quality: settings.quality,
        height: settings.height === "source" ? null : Number(settings.height),
        keepAudio: settings.audio !== "remove",
      })
    : null;
  $: title =
    activeTool === "trim"
      ? "Trim"
      : activeTool === "crop"
        ? "Crop"
        : activeTool === "resize"
          ? "Resize"
          : activeTool === "rotate"
            ? "Rotate"
            : activeTool === "speed"
              ? "Speed"
              : activeTool === "compress"
                ? "Compress"
                : activeTool === "audio"
                  ? "Extract audio"
                  : activeTool === "frame"
                    ? "Extract frame"
                    : activeTool === "gif"
                      ? "Make a GIF"
                      : "Convert";
  $: cropIsFull =
    cropRect.x <= 0.001 &&
    cropRect.y <= 0.001 &&
    cropRect.width >= 0.999 &&
    cropRect.height >= 0.999;
  $: speedDuration = speedFactor > 0 ? duration / speedFactor : duration;
  $: rotateWidth =
    info && (rotateQuarterTurns === 1 || rotateQuarterTurns === 3)
      ? info.height
      : info?.width ?? 0;
  $: rotateHeight =
    info && (rotateQuarterTurns === 1 || rotateQuarterTurns === 3)
      ? info.width
      : info?.height ?? 0;

  function commitIn() {
    const parsed = parseTimecode(inText);
    editingIn = false;
    if (parsed === null) {
      inText = formatTimecode(inPoint);
      return;
    }
    onRange("in", parsed, true);
  }

  function commitOut() {
    const parsed = parseTimecode(outText);
    editingOut = false;
    if (parsed === null) {
      outText = formatTimecode(outPoint);
      return;
    }
    onRange("out", parsed, true);
  }

  function even(value: number): number {
    const rounded = Math.max(2, Math.round(value));
    return rounded - (rounded % 2);
  }

  function evenPosition(value: number): number {
    const rounded = Math.max(0, Math.round(value));
    return rounded - (rounded % 2);
  }

  function applyCropFields() {
    if (!info) return;
    const x = Math.max(0, Math.min(info.width - 2, evenPosition(cropX)));
    const y = Math.max(0, Math.min(info.height - 2, evenPosition(cropY)));
    const width = Math.max(2, Math.min(info.width - x, even(cropW)));
    const height = Math.max(2, Math.min(info.height - y, even(cropH)));
    cropEditing = false;
    onCropRect({
      x: x / info.width,
      y: y / info.height,
      width: width / info.width,
      height: height / info.height,
    });
  }

  function chooseCropAspect(aspect: number | null) {
    onCropAspect(aspect);
    if (!info || !aspect) return;
    const frameAspect = info.width / info.height;
    let targetWidth = info.width;
    let targetHeight = even(info.width / aspect);
    if (aspect >= frameAspect) {
      targetHeight = info.height;
      targetWidth = even(info.height * aspect);
    }
    if (targetWidth > info.width) {
      targetWidth = info.width;
      targetHeight = even(targetWidth / aspect);
    }
    if (targetHeight > info.height) {
      targetHeight = info.height;
      targetWidth = even(targetHeight * aspect);
    }
    const x = evenPosition((info.width - targetWidth) / 2);
    const y = evenPosition((info.height - targetHeight) / 2);
    onCropRect({
      x: x / info.width,
      y: y / info.height,
      width: targetWidth / info.width,
      height: targetHeight / info.height,
    });
  }

  function applyCrop() {
    if (!info) return;
    let left = Math.round(cropRect.x * info.width);
    let top = Math.round(cropRect.y * info.height);
    let right = Math.round((cropRect.x + cropRect.width) * info.width);
    let bottom = Math.round((cropRect.y + cropRect.height) * info.height);
    if (left <= 3) left = 0;
    if (top <= 3) top = 0;
    if (info.width - right <= 3) right = info.width;
    if (info.height - bottom <= 3) bottom = info.height;
    const x = Math.max(0, Math.min(info.width - 2, evenPosition(left)));
    const y = Math.max(0, Math.min(info.height - 2, evenPosition(top)));
    const width = Math.max(2, Math.min(info.width - x, even(right - x)));
    const height = Math.max(2, Math.min(info.height - y, even(bottom - y)));
    onEdit({ kind: "crop", x, y, width, height });
  }

  function applyResize() {
    onEdit({
      kind: "resize",
      width: resizeMode === "pixels" ? resizeWidth : null,
      height: resizeMode === "pixels" ? resizeHeight : null,
      percent: resizeMode === "percent" ? resizePercent : null,
      preserveAspect: resizePreserve,
      allowUpscale: resizeAllowUpscale,
    });
  }

  function applyRotate() {
    if (rotateQuarterTurns === 0 && !rotateFlipH && !rotateFlipV) return;
    onEdit({
      kind: "rotate",
      quarterTurns: rotateQuarterTurns,
      flipHorizontal: rotateFlipH,
      flipVertical: rotateFlipV,
    });
  }

  function applySpeed() {
    onEdit({ kind: "speed", factor: speedFactor });
  }

  function applyCompress() {
    onEdit({
      kind: "compress",
      quality: compressQuality,
      maxHeight:
        compressMaxHeight === "source" ? null : Number(compressMaxHeight),
      audioBitrate: compressAudioBitrate,
    });
  }

  function selectMode(mode: "copy" | "accurate") {
    if (mode === "copy") {
      onSettings({ mode, format: "source", height: "source", quality: "balanced", audio: "keep" });
    } else {
      onSettings({
        mode,
        format: info?.video ? "mp4" : "m4a",
        height: "source",
        quality: "balanced",
        audio: "aac",
      });
    }
  }
</script>

<aside class="inspector" aria-label="Media inspector">
  <div class="inspector-head">
    <h2>{title}</h2>
    <button class="panel-close" type="button" title="Close panel" aria-label="Close panel" onclick={onClose}>
      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-close" /></svg>
    </button>
  </div>

  <div class="inspector-body">
    {#if !info}
      <p class="hint">Reading this file…</p>
    {:else if activeTool === "trim"}
      <section class="section">
        <h3>Cut mode</h3>
        <div class="segwide" role="group" aria-label="Cut mode">
          <button class:active={settings.mode === "copy"} type="button" onclick={() => selectMode("copy")}>Fast copy</button>
          <button class:active={settings.mode === "accurate"} type="button" onclick={() => selectMode("accurate")}>Accurate</button>
        </div>
        <p class="hint">
          {#if fastCopy}
            Fast copy keeps the original streams and cuts at the nearest keyframes. It is quick, but the result can start slightly before the selected point.
          {:else}
            Accurate re-encodes the selected range for a frame-accurate cut. It takes longer and creates a new encoded stream.
          {/if}
        </p>
      </section>

      <section class="section">
        <h3>Range</h3>
        <div class="two">
          <label class="field">
            <span>In</span>
            <input
              value={inText}
              inputmode="decimal"
              spellcheck="false"
              onfocus={() => (editingIn = true)}
              oninput={(event) => (inText = event.currentTarget.value)}
              onblur={commitIn}
              onkeydown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  inText = formatTimecode(inPoint);
                  editingIn = false;
                  event.currentTarget.blur();
                }
              }}
            />
          </label>
          <label class="field">
            <span>Out</span>
            <input
              value={outText}
              inputmode="decimal"
              spellcheck="false"
              onfocus={() => (editingOut = true)}
              oninput={(event) => (outText = event.currentTarget.value)}
              onblur={commitOut}
              onkeydown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  outText = formatTimecode(outPoint);
                  editingOut = false;
                  event.currentTarget.blur();
                }
              }}
            />
          </label>
        </div>
        <div class="summary"><span>Selected duration</span><b>{formatTimecode(selectionDuration)}</b></div>
        <button class="textbtn" type="button" onclick={onResetRange}>Reset to the full file</button>
      </section>

      <section class="section">
        <h3>Output</h3>
        <label class="field">
          <span>Format</span>
          <select
            value={settings.format}
            disabled={fastCopy}
            onchange={(event) => onSettings({ format: event.currentTarget.value as TrimSettings["format"] })}
          >
            {#if fastCopy}
              <option value="source">Same as source · {info.format}</option>
            {:else if info.video}
              <option value="mp4">MP4 · H.264</option>
              <option value="mov">MOV · H.264</option>
              <option value="webm">WebM · VP9</option>
            {:else}
              <option value="m4a">M4A · AAC</option>
              <option value="mp3">MP3</option>
              <option value="wav">WAV</option>
            {/if}
          </select>
        </label>

        {#if info.video && !fastCopy}
          <div class="two">
            <label class="field">
              <span>Resolution</span>
              <select
                value={settings.height}
                onchange={(event) => onSettings({ height: event.currentTarget.value as TrimSettings["height"] })}
              >
                <option value="source">Keep original</option>
                <option value="1080">1080p (Full HD)</option>
                <option value="720">720p (HD)</option>
                <option value="480">480p (SD)</option>
              </select>
            </label>
            <label class="field">
              <span>Quality</span>
              <select
                value={settings.quality}
                onchange={(event) => onSettings({ quality: event.currentTarget.value as TrimSettings["quality"] })}
              >
                <option value="better">Best quality</option>
                <option value="balanced">Balanced</option>
                <option value="smaller">Smaller file</option>
              </select>
            </label>
          </div>
          <label class="field">
            <span>Audio</span>
            <select
              value={settings.audio}
              onchange={(event) => onSettings({ audio: event.currentTarget.value as TrimSettings["audio"] })}
            >
              {#if info.audio}
                <option value="aac">Re-encode audio</option>
                <option value="remove">Remove audio</option>
              {:else}
                <option value="remove">No audio track</option>
              {/if}
            </select>
          </label>
        {:else if !info.video && !fastCopy && settings.format !== "wav"}
          <label class="field">
            <span>Quality</span>
            <select
              value={settings.quality}
              onchange={(event) => onSettings({ quality: event.currentTarget.value as TrimSettings["quality"] })}
            >
              <option value="better">Best quality</option>
              <option value="balanced">Balanced</option>
              <option value="smaller">Smaller file</option>
            </select>
          </label>
        {:else if fastCopy}
          <p class="hint">Fast copy keeps the original resolution and audio. Switch to Accurate to change them.</p>
        {/if}

        <div class="summary">
          <span>Estimated size</span>
          <b>{exportEstimate === null ? "—" : `About ${formatBytes(exportEstimate)}`}</b>
        </div>
        {#if !fastCopy && info.video}
          <p class="hint">Video size depends on the picture, so the copy can come out larger or smaller.</p>
        {/if}
        {#if lastExport}
          <p class="hint">Last copy: {formatTimecode(lastExport.duration)} · {formatBytes(lastExport.bytes)}</p>
          {#if fastCopy && Math.abs(lastExport.duration - selectionDuration) > 0.08}
            <p class="hint warning">
              Fast copy starts at the nearest keyframe, so the copy runs {formatTimecode(lastExport.duration)}.
            </p>
          {/if}
        {/if}
      </section>

    {:else if activeTool === "crop"}
      <section class="section">
        <h3>Frame</h3>
        <p class="hint">Drag the crop box on the preview, or enter pixels. The frame is the current working copy.</p>
        <div class="two">
          <label class="field"><span>X</span><input type="number" min="0" step="2" bind:value={cropX} onfocus={() => (cropEditing = true)} oninput={() => (cropEditing = true)} onchange={applyCropFields} onblur={applyCropFields} /></label>
          <label class="field"><span>Y</span><input type="number" min="0" step="2" bind:value={cropY} onfocus={() => (cropEditing = true)} oninput={() => (cropEditing = true)} onchange={applyCropFields} onblur={applyCropFields} /></label>
        </div>
        <div class="two">
          <label class="field"><span>Width</span><input type="number" min="2" step="2" bind:value={cropW} onfocus={() => (cropEditing = true)} oninput={() => (cropEditing = true)} onchange={applyCropFields} onblur={applyCropFields} /></label>
          <label class="field"><span>Height</span><input type="number" min="2" step="2" bind:value={cropH} onfocus={() => (cropEditing = true)} oninput={() => (cropEditing = true)} onchange={applyCropFields} onblur={applyCropFields} /></label>
        </div>
        <div class="aspects">
          <button type="button" class:active={cropAspect === null} onclick={() => chooseCropAspect(null)}>Free</button>
          <button type="button" class:active={cropAspect === info.width / info.height} onclick={() => chooseCropAspect(info.width / info.height)}>Original</button>
          <button type="button" class:active={cropAspect === 16 / 9} onclick={() => chooseCropAspect(16 / 9)}>16:9</button>
          <button type="button" class:active={cropAspect === 9 / 16} onclick={() => chooseCropAspect(9 / 16)}>9:16</button>
          <button type="button" class:active={cropAspect === 1} onclick={() => chooseCropAspect(1)}>1:1</button>
          <button type="button" class:active={cropAspect === 4 / 3} onclick={() => chooseCropAspect(4 / 3)}>4:3</button>
        </div>
        <div class="summary"><span>Frame</span><b>{info.width} × {info.height}</b></div>
        <p class="hint">The crop is saved as a cached working copy. The original is untouched.</p>
      </section>

    {:else if activeTool === "resize"}
      <section class="section">
        <h3>Size</h3>
        <div class="segwide">
          <button type="button" class:active={resizeMode === "pixels"} onclick={() => (resizeMode = "pixels")}>Pixels</button>
          <button type="button" class:active={resizeMode === "percent"} onclick={() => (resizeMode = "percent")}>Percent</button>
        </div>
        {#if resizeMode === "pixels"}
          <div class="two">
            <label class="field"><span>Width</span><input type="number" min="2" step="2" bind:value={resizeWidth} /></label>
            <label class="field"><span>Height</span><input type="number" min="2" step="2" bind:value={resizeHeight} /></label>
          </div>
        {:else}
          <label class="field"><span>Scale (%)</span><input type="number" min="1" max="1000" bind:value={resizePercent} /></label>
        {/if}
        <label class="checkline"><input type="checkbox" bind:checked={resizePreserve} />Keep proportions</label>
        <label class="checkline"><input type="checkbox" bind:checked={resizeAllowUpscale} />Allow upscaling</label>
        <div class="summary"><span>Current</span><b>{info.width} × {info.height}</b></div>
        <p class="hint">Resizing re-encodes the video. The original is untouched.</p>
      </section>

    {:else if activeTool === "rotate"}
      <section class="section">
        <h3>Rotation</h3>
        <label class="field"><span>Turn</span>
          <select bind:value={rotateQuarterTurns}>
            <option value={1}>90° right</option>
            <option value={3}>90° left</option>
            <option value={2}>180°</option>
            <option value={0}>No quarter turn</option>
          </select>
        </label>
        <label class="checkline"><input type="checkbox" bind:checked={rotateFlipH} />Flip horizontally</label>
        <label class="checkline"><input type="checkbox" bind:checked={rotateFlipV} />Flip vertically</label>
        <div class="summary"><span>Current frame</span><b>{info.width} × {info.height}</b></div>
        <div class="summary"><span>After applying</span><b>{rotateWidth} × {rotateHeight}</b></div>
        <p class="hint">Rotation is physical; old rotation metadata is removed from the working copy.</p>
      </section>

    {:else if activeTool === "speed"}
      <section class="section">
        <h3>Playback speed</h3>
        <label class="field"><span>Speed</span>
          <select bind:value={speedFactor}>
            <option value={0.25}>0.25×</option>
            <option value={0.5}>0.5×</option>
            <option value={1}>1×</option>
            <option value={1.5}>1.5×</option>
            <option value={2}>2×</option>
            <option value={4}>4×</option>
          </select>
        </label>
        <div class="summary"><span>Current duration</span><b>{formatTimecode(duration)}</b></div>
        <div class="summary"><span>Approx. duration</span><b>{formatTimecode(speedDuration)}</b></div>
        <p class="hint">Audio pitch is preserved. Encoded duration can land on frame boundaries; the actual duration is measured after applying, and the in/out selection scales with it.</p>
      </section>

    {:else if activeTool === "compress"}
      <section class="section">
        <h3>Compression</h3>
        <label class="field"><span>Quality</span>
          <select bind:value={compressQuality}>
            <option value="smaller">Smaller file</option>
            <option value="balanced">Balanced</option>
            <option value="best">Best quality</option>
          </select>
        </label>
        <div class="two">
          <label class="field"><span>Max height</span>
            <select bind:value={compressMaxHeight}>
              <option value="source">Keep original</option>
              <option value="1080">1080p (Full HD)</option>
              <option value="720">720p (HD)</option>
              <option value="480">480p (SD)</option>
            </select>
          </label>
          <label class="field"><span>Audio</span>
            <select bind:value={compressAudioBitrate}>
              <option value={128}>128 kbps</option>
              <option value={160}>160 kbps</option>
              <option value={192}>192 kbps</option>
            </select>
          </label>
        </div>
        <div class="summary"><span>Current size</span><b>{formatBytes(info.bytes)}</b></div>
        {#if lastCompress}
          <div class="summary">
            <span>Last compression</span>
            <b>{formatBytes(lastCompress.before)} → {formatBytes(lastCompress.after)}</b>
          </div>
        {/if}
        <p class="hint">The result is measured from the real file. If it is larger, the working copy still updates and can be undone.</p>
      </section>

    {:else if activeTool === "audio"}
      <section class="section">
        <h3>Extract audio</h3>
        <p class="hint">Writes the audio as its own file{hasRange ? ", from In to Out" : ""}. The video is left out.</p>
        <label class="field">
          <span>Format</span>
          <select bind:value={audioFormat}>
            <option value="m4a">M4A · AAC</option>
            <option value="mp3">MP3</option>
            <option value="wav">WAV</option>
          </select>
        </label>
        <div class="summary"><span>Source</span><b>{hasRange ? `In to Out · ${formatTimecode(selectionDuration)}` : "Full file"}</b></div>
      </section>
    {:else if activeTool === "frame"}
      <section class="section">
        <h3>Extract frame</h3>
        <p class="hint">Saves the frame at the playhead at full size, named by its time.</p>
        <label class="field">
          <span>Format</span>
          <select bind:value={frameFormat}>
            <option value="png">PNG</option>
            <option value="jpg">JPEG</option>
          </select>
        </label>
        <div class="summary"><span>Frame time</span><b>{formatTimecode(playhead)}</b></div>
      </section>
    {:else if activeTool === "gif"}
      <section class="section">
        <h3>Make a GIF</h3>
        <p class="hint">Writes a looping GIF at 12 frames per second, 640 pixels wide{hasRange ? ", from In to Out" : ", of the whole clip"}. Best for short clips.</p>
        <div class="summary"><span>Source</span><b>{hasRange ? `In to Out · ${formatTimecode(selectionDuration)}` : "Full file"}</b></div>
      </section>
    {:else}
      <section class="section">
        <h3>Convert</h3>
        <p class="hint">Writes the whole file in another format. The original stays untouched.</p>
        <label class="field">
          <span>Format</span>
          <select bind:value={convertFormat}>
            {#if info.video}
              <option value="mp4">MP4 · H.264</option>
              <option value="webm">WebM · VP9</option>
            {:else}
              <option value="mp3">MP3</option>
              <option value="wav">WAV</option>
            {/if}
          </select>
        </label>
        <div class="summary"><span>Source</span><b>Full file</b></div>
      </section>
    {/if}

    {#if ["crop", "resize", "rotate", "speed", "compress"].includes(activeTool)}
      <p class="note">Each edit makes a working copy you can undo. Many edits in a row can lower quality a little each time; the original file isn't changed.</p>
    {:else}
      <p class="note">A new file is written where you choose. The original file stays untouched.</p>
    {/if}

    {#if workingCopyCount > 0}
      <div class="summary">
        <span>Working cache ({workingCopyCount})</span>
        <b>{formatBytes(workingCacheBytes)}</b>
      </div>
      <button class="textbtn" type="button" disabled={busy} onclick={onResetOriginal}>{ACTIONS.revert}</button>
    {/if}

    <div class="history">
      <div class="history-head">
        <h3>History</h3>
        <div class="history-actions">
          <button type="button" title={undoText} aria-label={undoText} disabled={!canUndo} onclick={onUndo}>
            <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-undo" /></svg>
          </button>
          <button type="button" title={redoText} aria-label={redoText} disabled={!canRedo} onclick={onRedo}>
            <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-redo" /></svg>
          </button>
        </div>
      </div>
      {#each history as entry, index}
        <div class="history-row" class:now={index === history.length - 1}>
          <span class="dot"></span>
          <span>{entry.label}</span>
        </div>
      {/each}
    </div>
  </div>

  <div class="inspector-foot">
    {#if busy}
      <div class="job" role="status" aria-live="polite">
        <div class="job-line">
          <span>{activeTool === "trim" ? "Writing the copy…" : "Applying…"}</span>
          <b>{progress === null ? "" : `${Math.round(progress)}%`}</b>
          <button type="button" class="cancel-job" onclick={onCancel}>Cancel</button>
        </div>
        <div class="bar"><i style:width={`${progress ?? 8}%`}></i></div>
      </div>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}

    {#if activeTool === "trim"}
      <button class="primary" type="button" onclick={onExport} disabled={busy || duration <= 0 || selectionDuration <= 0}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-export" /></svg>
        {ACTIONS.export}
      </button>
      <button class="secondary" type="button" onclick={() => onFrame(frameFormat)} disabled={busy || !info?.video}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-frame" /></svg>
        Save a frame instead
      </button>
    {:else if activeTool === "crop"}
      <button class="primary" type="button" onclick={applyCrop} disabled={busy || !info?.video || cropIsFull}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-crop" /></svg>
        Apply crop to working copy
      </button>
      <button class="secondary" type="button" onclick={() => { onCropAspect(null); onCropRect({ x: 0, y: 0, width: 1, height: 1 }); }} disabled={busy || cropIsFull}>
        Reset crop
      </button>
    {:else if activeTool === "resize"}
      <button class="primary" type="button" onclick={applyResize} disabled={busy || !info?.video}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-resize" /></svg>
        Apply resize
      </button>
    {:else if activeTool === "rotate"}
      <button class="primary" type="button" onclick={applyRotate} disabled={busy || !info?.video || (rotateQuarterTurns === 0 && !rotateFlipH && !rotateFlipV)}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-rotate" /></svg>
        Apply rotation
      </button>
    {:else if activeTool === "speed"}
      <button class="primary" type="button" onclick={applySpeed} disabled={busy}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-speed" /></svg>
        Apply speed
      </button>
    {:else if activeTool === "compress"}
      <button class="primary" type="button" onclick={applyCompress} disabled={busy}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-compress" /></svg>
        Compress working copy
      </button>
    {:else if activeTool === "audio"}
      <button class="primary" type="button" onclick={() => onExtractAudio(audioFormat)} disabled={busy || !info?.audio}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-audio" /></svg>
        Extract audio copy
      </button>
    {:else if activeTool === "frame"}
      <button class="primary" type="button" onclick={() => onFrame(frameFormat)} disabled={busy || !info?.video}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-frame" /></svg>
        Save frame
      </button>
    {:else if activeTool === "gif"}
      <button class="primary" type="button" onclick={onGif} disabled={busy || !info?.video}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-gif" /></svg>
        Make a GIF copy
      </button>
    {:else}
      <button class="primary" type="button" onclick={() => onConvert(convertFormat)} disabled={busy}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-convert" /></svg>
        Convert a copy
      </button>
    {/if}
  </div>
</aside>

<style>
  .inspector {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-left: 1px solid var(--border-subtle);
    background: var(--bg-surface);
  }
  .inspector-head {
    height: 42px;
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 8px 0 14px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .inspector-head h2 { flex: 1; margin: 0; font-size: var(--text-sm); font-weight: 500; }
  .panel-close {
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }
  .panel-close:hover { background: var(--bg-subtle); color: var(--text-primary); }
  .panel-close .ico { width: 16px; height: 16px; }
  .inspector-body { flex: 1; min-height: 0; overflow: auto; padding: 14px; }
  .inspector-foot { flex: none; padding: 10px 14px 12px; border-top: 1px solid var(--border-subtle); background: var(--bg-surface); }
  .section { margin: 0 0 18px; }
  .section h3 {
    margin: 0 0 8px;
    font-size: var(--text-2xs);
    font-weight: 500;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--text-secondary);
  }
  .segwide {
    display: flex;
    width: 100%;
    margin-bottom: 8px;
    overflow: hidden;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
  }
  .segwide button {
    flex: 1;
    height: 30px;
    border: 0;
    border-right: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-2xs);
    cursor: pointer;
  }
  .segwide button:last-child { border-right: 0; }
  .segwide button.active { background: var(--bg-subtle); color: var(--text-primary); font-weight: 500; box-shadow: inset 0 -2px 0 var(--action-primary); }
  .hint { margin: 0 0 10px; font-size: var(--text-2xs); line-height: 1.5; color: var(--text-secondary); }
  .hint.warning { color: var(--media-proxy); }
  .field { display: block; margin: 0 0 10px; }
  .field > span { display: block; margin-bottom: 4px; font-size: var(--text-2xs); color: var(--text-secondary); }
  .field input,
  .field select {
    width: 100%;
    height: 34px;
    padding: 0 9px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: 400 var(--text-xs)/1.4 var(--font-ui);
    font-variant-numeric: tabular-nums;
  }
  .field select:disabled,
  .field input:disabled { background: var(--bg-subtle); color: var(--text-secondary); }
  .field input:focus,
  .field select:focus { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .aspects { display: flex; flex-wrap: wrap; gap: 4px; margin: 2px 0 10px; }
  .aspects button {
    height: 26px;
    padding: 0 7px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-2xs);
    cursor: pointer;
  }
  .aspects button:hover { background: var(--bg-subtle); color: var(--text-primary); }
  .aspects button.active { border-color: var(--action-primary); background: var(--bg-subtle); color: var(--text-primary); font-weight: 500; }
  .summary {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    margin: 6px 0 10px;
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    font-size: var(--text-2xs);
    color: var(--text-secondary);
  }
  .summary b { font-size: var(--text-xs); font-weight: 500; color: var(--text-primary); font-variant-numeric: tabular-nums; }
  .textbtn {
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
  .textbtn:hover { color: var(--action-primary-hover); }
  .primary {
    width: 100%;
    height: 38px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    border: 1px solid var(--action-primary);
    border-radius: var(--radius-control);
    background: var(--action-primary);
    color: var(--text-on-action);
    font: inherit;
    font-size: var(--text-xs);
    font-weight: 500;
    cursor: pointer;
  }
  .primary:hover:not(:disabled) { background: var(--action-primary-hover); border-color: var(--action-primary-hover); }
  .primary:disabled { background: var(--bg-subtle); border-color: var(--border-subtle); color: var(--text-secondary); cursor: default; }
  .primary .ico { width: 16px; height: 16px; }
  .secondary {
    width: 100%;
    height: 34px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin-top: 6px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-2xs);
    cursor: pointer;
  }
  .secondary:hover:not(:disabled) { background: var(--bg-subtle); color: var(--text-primary); }
  .secondary:disabled { opacity: 0.45; cursor: default; }
  .secondary .ico { width: 15px; height: 15px; }
  .note { margin: 12px 0 0; font-size: 9px; line-height: 1.55; color: var(--text-secondary); }
  .error { margin: 8px 0 10px; padding: 8px 9px; border: 1px solid var(--border-strong); border-radius: var(--radius-control); color: var(--file-pdf); font-size: var(--text-2xs); line-height: 1.45; }
  .job { margin: 8px 0 10px; padding: 8px 9px; border-radius: var(--radius-control); background: var(--bg-subtle); }
  .job-line { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: var(--text-2xs); color: var(--text-secondary); }
  .job-line b { color: var(--text-primary); font-variant-numeric: tabular-nums; }
  .cancel-job { margin-left: 4px; padding: 0; border: 0; background: none; color: var(--action-primary); font: inherit; font-size: var(--text-2xs); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
  .bar { height: 4px; margin-top: 6px; overflow: hidden; border-radius: 2px; background: var(--border-subtle); }
  .bar i { display: block; height: 100%; background: var(--action-primary); transition: width 120ms linear; }
  .history { margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--border-subtle); }
  .history-head { display: flex; align-items: center; gap: 8px; }
  .history-head h3 {
    flex: 1;
    margin: 0 0 6px;
    font-size: var(--text-2xs);
    font-weight: 500;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--text-secondary);
  }
  .history-actions { display: flex; gap: 2px; margin-bottom: 4px; }
  .history-actions button {
    width: 26px;
    height: 24px;
    display: grid;
    place-items: center;
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }
  .history-actions button:hover:not(:disabled) { background: var(--bg-subtle); color: var(--text-primary); }
  .history-actions button:disabled { opacity: 0.35; cursor: default; }
  .history-actions .ico { width: 14px; height: 14px; }
  .history-row { display: flex; align-items: flex-start; gap: 7px; padding: 4px 0; font-size: var(--text-2xs); line-height: 1.4; color: var(--text-secondary); }
  .history-row .dot { width: 5px; height: 5px; flex: none; margin-top: 5px; border-radius: 50%; background: var(--border-strong); }
  .history-row.now { color: var(--text-primary); }
  .history-row.now .dot { background: var(--action-primary); }
  @media (max-width: 960px) {
    .inspector {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      z-index: 20;
      width: min(320px, 90vw);
      box-shadow: var(--shadow-float);
    }
  }
</style>
