<script lang="ts">
  import { get } from "svelte/store";
  import { addGeneratedDoc, deskMetrics } from "./state";
  import { showToast } from "./ui";
  import { formatBytes } from "./labels";
  import { IMAGE_EXTENSIONS, MEDIA_EXTENSIONS } from "./fileTypes";
  import { inspectImage, transformImage } from "./imageCore";
  import {
    cancelMediaOperation,
    convertMedia,
    editMedia,
    mediaOutputExtension,
  } from "./mediaCore";

  type Kind = "images" | "media";
  interface QueueItem {
    id: string;
    file: File;
    name: string;
    size: number;
    ext: string;
    kind: Kind;
  }

  let files: QueueItem[] = [];
  let activeKind: Kind = "images";
  let running = false;
  let cancelRequested = false;
  let status = "";
  let failed = 0;
  let saved = 0;
  let directory: FileSystemDirectoryHandle | null = null;

  let imageAction: "resize" | "convert" = "resize";
  let imageWidth = 1600;
  let imageHeight = 1200;
  let imagePercent = 50;
  let imageMode: "pixels" | "percent" = "pixels";
  let imagePreserve = true;
  let imageAllowUpscale = false;
  let imageFormat = "source";
  let imageQuality = 85;

  let mediaAction: "compress" | "resize" | "rotate" | "speed" | "convert" = "compress";
  let mediaQuality: "smaller" | "balanced" | "better" = "balanced";
  let mediaMaxHeight = 720;
  let mediaWidth = 1280;
  let mediaHeight = 720;
  let mediaPercent = 50;
  let mediaMode: "pixels" | "percent" = "percent";
  let mediaPreserve = true;
  let mediaAllowUpscale = false;
  let mediaQuarter = 1;
  let mediaFlipH = false;
  let mediaFlipV = false;
  let mediaSpeed = 1.5;
  let mediaConvertFormat: "mp4" | "webm" | "mp3" | "wav" | "gif" = "mp4";

  const IMAGE_FORMATS = ["source", "png", "jpg", "webp", "avif", "bmp", "tiff", "gif", "ico"];
  const MEDIA_FORMATS = ["mp4", "webm", "mp3", "wav", "gif"];
  const AUDIO_EXTENSIONS_LOCAL = new Set(["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma"]);

  $: counts = {
    images: files.filter((file) => file.kind === "images").length,
    media: files.filter((file) => file.kind === "media").length,
  };
  $: activeFiles = files.filter((file) => file.kind === activeKind);

  function id(): string {
    return typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function extOf(name: string): string {
    return name.split(".").pop()?.toLowerCase() ?? "";
  }

  function kindOf(ext: string): Kind | null {
    if (IMAGE_EXTENSIONS.includes(ext)) return "images";
    if (MEDIA_EXTENSIONS.includes(ext)) return "media";
    return null;
  }

  function addFiles(list: FileList | File[]) {
    const next = [...files];
    const seen = new Set(next.map((item) => `${item.name}:${item.size}:${item.file.lastModified}`));
    for (const file of Array.from(list)) {
      const ext = extOf(file.name);
      const kind = kindOf(ext);
      if (!kind) continue;
      const key = `${file.name}:${file.size}:${file.lastModified}`;
      if (seen.has(key)) continue;
      seen.add(key);
      next.push({ id: id(), file, name: file.name, size: file.size, ext, kind });
    }
    files = next;
    if (!counts[activeKind] && next.length) {
      activeKind = next[0].kind;
    }
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    if (event.dataTransfer?.files?.length) addFiles(event.dataTransfer.files);
  }

  function pickInput(folder = false) {
    if (running) return;
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.style.display = "none";
    if (folder) {
      (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    }
    document.body.appendChild(input);
    input.onchange = () => {
      if (input.files?.length) addFiles(input.files);
      input.remove();
    };
    input.addEventListener("cancel", () => input.remove(), { once: true });
    input.click();
  }

  async function chooseDirectory() {
    const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
    if (!picker) {
      showToast("This browser cannot write to a folder. Outputs will be added to the workspace.");
      return;
    }
    try {
      directory = await picker();
      showToast(`Outputs will be saved in ${directory.name}.`);
    } catch {
      // Cancelled.
    }
  }

  function removeItem(item: QueueItem) {
    if (running) return;
    files = files.filter((entry) => entry.id !== item.id);
  }

  function clearQueue() {
    if (running) return;
    files = [];
    status = "";
  }

  function imageSpec(width: number, height: number) {
    if (imageAction === "convert") return { kind: "none" as const };
    if (imageMode === "percent") {
      const factor = Math.max(1, Math.min(1000, Number(imagePercent) || 1)) / 100;
      return {
        kind: "resize" as const,
        width: Math.max(1, Math.round(width * factor)),
        height: Math.max(1, Math.round(height * factor)),
        preserve: false,
      };
    }
    let targetWidth = Math.max(1, Math.round(Number(imageWidth) || width));
    let targetHeight = Math.max(1, Math.round(Number(imageHeight) || height));
    if (imagePreserve) {
      const scale = Math.min(targetWidth / width, targetHeight / height);
      targetWidth = Math.max(1, Math.round(width * scale));
      targetHeight = Math.max(1, Math.round(height * scale));
    }
    if (!imageAllowUpscale) {
      const scale = Math.min(1, targetWidth / width, targetHeight / height);
      targetWidth = Math.max(1, Math.round(width * scale));
      targetHeight = Math.max(1, Math.round(height * scale));
    }
    return { kind: "resize" as const, width: targetWidth, height: targetHeight, preserve: false };
  }

  async function prepareImage(item: QueueItem): Promise<{ bytes: Uint8Array; ext: string }> {
    const ext = extOf(item.name);
    if (["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif", "ico"].includes(ext)) {
      return { bytes: new Uint8Array(await item.file.arrayBuffer()), ext };
    }
    if (ext === "heic" || ext === "heif") {
      const { default: heic2any } = await import("heic2any");
      const converted = await heic2any({ blob: item.file, toType: "image/png" });
      const png = Array.isArray(converted) ? converted[0] : converted;
      return { bytes: new Uint8Array(await png.arrayBuffer()), ext: "png" };
    }
    const url = URL.createObjectURL(item.file);
    try {
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("Preview failed."));
        image.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth || 1024;
      canvas.height = image.naturalHeight || 1024;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas unavailable.");
      context.drawImage(image, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Conversion failed.");
      return { bytes: new Uint8Array(await blob.arrayBuffer()), ext: "png" };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function dimensionsOf(file: File): Promise<{ width: number; height: number } | null> {
    try {
      const info = await inspectImage(new Uint8Array(await file.arrayBuffer()), extOf(file.name));
      return { width: info.width, height: info.height };
    } catch {
      return null;
    }
  }

  function mediaDimensions(file: File): Promise<{ width: number; height: number } | null> {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement("video");
      video.preload = "metadata";
      video.onloadedmetadata = () => {
        const width = video.videoWidth;
        const height = video.videoHeight;
        URL.revokeObjectURL(url);
        resolve(width && height ? { width, height } : null);
      };
      video.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      video.src = url;
    });
  }

  async function writeOutput(name: string, bytes: Uint8Array, mime: string, kind: "image" | "media", ext: string) {
    if (directory) {
      const handle = await directory.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime }));
      await writable.close();
      return;
    }
    await addGeneratedDoc(name, new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime }), kind, ext);
  }

  function mimeFor(ext: string): string {
    if (ext === "png") return "image/png";
    if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
    if (ext === "webp") return "image/webp";
    if (ext === "avif") return "image/avif";
    if (ext === "bmp") return "image/bmp";
    if (ext === "tif" || ext === "tiff") return "image/tiff";
    if (ext === "gif") return "image/gif";
    if (ext === "ico") return "image/x-icon";
    if (ext === "mp4" || ext === "m4v") return "video/mp4";
    if (ext === "webm") return "video/webm";
    if (ext === "mov") return "video/quicktime";
    if (ext === "mkv") return "video/x-matroska";
    if (ext === "avi") return "video/x-msvideo";
    if (ext === "mp3") return "audio/mpeg";
    if (ext === "wav") return "audio/wav";
    if (ext === "m4a") return "audio/mp4";
    if (ext === "ogg" || ext === "opus") return "audio/ogg";
    return "application/octet-stream";
  }

  async function processImage(item: QueueItem) {
    const source = await prepareImage(item);
    let outputExt = imageAction === "convert" && imageFormat !== "source" ? imageFormat : source.ext;
    let spec;
    if (imageAction === "resize") {
      const dimensions = await dimensionsOf(new File([source.bytes.slice().buffer as ArrayBuffer], `batch.${source.ext}`));
      if (!dimensions) throw new Error("This image format cannot be resized here.");
      spec = imageSpec(dimensions.width, dimensions.height);
    } else {
      spec = { kind: "none" as const };
    }
    const output = await transformImage(source.bytes, source.ext, spec, outputExt === source.ext ? null : outputExt, imageQuality);
    const stem = item.name.replace(/\.[^.]+$/, "");
    await writeOutput(`${stem}-batch.${outputExt}`, output, mimeFor(outputExt), "image", outputExt);
  }

  async function processMedia(item: QueueItem) {
    const sourceExt = extOf(item.name);
    const audioOnly = AUDIO_EXTENSIONS_LOCAL.has(sourceExt);
    const bytes = new Uint8Array(await item.file.arrayBuffer());
    let output: Uint8Array;
    let outputExt = mediaOutputExtension(sourceExt);
    if (mediaAction === "convert") {
      output = await convertMedia(bytes, sourceExt, mediaConvertFormat);
      outputExt = mediaConvertFormat;
    } else if (mediaAction === "resize") {
      if (audioOnly) throw new Error("Resize needs a video file.");
      const dimensions = await mediaDimensions(item.file);
      if (!dimensions) throw new Error("This media file cannot be resized here.");
      let width = Math.max(1, Number(mediaWidth) || dimensions.width);
      let height = Math.max(1, Number(mediaHeight) || dimensions.height);
      if (mediaMode === "percent") {
        const factor = Math.max(1, Math.min(1000, Number(mediaPercent) || 1)) / 100;
        width = Math.max(1, Math.round(dimensions.width * factor));
        height = Math.max(1, Math.round(dimensions.height * factor));
      } else if (mediaPreserve) {
        const scale = Math.min(width / dimensions.width, height / dimensions.height);
        width = Math.max(1, Math.round(dimensions.width * scale));
        height = Math.max(1, Math.round(dimensions.height * scale));
      }
      if (!mediaAllowUpscale) {
        const scale = Math.min(1, width / dimensions.width, height / dimensions.height);
        width = Math.max(1, Math.round(dimensions.width * scale));
        height = Math.max(1, Math.round(dimensions.height * scale));
      }
      output = await editMedia(bytes, sourceExt, { kind: "resize", width, height }, undefined);
    } else if (mediaAction === "rotate") {
      if (audioOnly) throw new Error("Rotate needs a video file.");
      output = await editMedia(bytes, sourceExt, {
        kind: "rotate",
        quarterTurns: mediaQuarter,
        flipHorizontal: mediaFlipH,
        flipVertical: mediaFlipV,
      });
    } else if (mediaAction === "speed") {
      output = await editMedia(bytes, sourceExt, { kind: "speed", factor: mediaSpeed, audioOnly });
    } else {
      output = await editMedia(bytes, sourceExt, {
        kind: "compress",
        quality: mediaQuality,
        maxHeight: mediaMaxHeight,
        audioBitrate: 128,
        audioOnly,
      });
    }
    const stem = item.name.replace(/\.[^.]+$/, "");
    const kind = outputExt === "gif" ? "image" : "media";
    await writeOutput(`${stem}-batch.${outputExt}`, output, mimeFor(outputExt), kind, outputExt);
  }

  async function run() {
    if (running) return;
    const list = activeFiles;
    if (!list.length) {
      showToast("Add files to the queue first.");
      return;
    }
    running = true;
    cancelRequested = false;
    saved = 0;
    failed = 0;
    status = `Processing 1 of ${list.length}…`;
    for (let index = 0; index < list.length; index += 1) {
      if (cancelRequested) break;
      status = `Processing ${index + 1} of ${list.length}…`;
      try {
        if (activeKind === "images") await processImage(list[index]);
        else await processMedia(list[index]);
        saved += 1;
      } catch (err) {
        failed += 1;
        if (failed === 1) {
          showToast(err instanceof Error ? err.message : "One file could not be processed.");
        }
      }
    }
    status = cancelRequested
      ? `Cancelled. ${saved} file${saved === 1 ? "" : "s"} completed.`
      : `Finished. ${saved} file${saved === 1 ? "" : "s"} saved${failed ? `, ${failed} failed` : ""}.`;
    running = false;
    cancelRequested = false;
  }

  function cancel() {
    cancelRequested = true;
    cancelMediaOperation();
    status = "Cancelling…";
  }

  function backToWorkspace() {
    if (directory) {
      directory = null;
      showToast("Outputs will be added to the workspace.");
    }
  }
</script>

<div class="batch">
  <div class="batch-head">
    <div class="batch-kinds" role="tablist" aria-label="Batch type">
      <button type="button" role="tab" aria-selected={activeKind === "images"} class:active={activeKind === "images"} onclick={() => (activeKind = "images")} disabled={running}>
        Images ({counts.images})
      </button>
      <button type="button" role="tab" aria-selected={activeKind === "media"} class:active={activeKind === "media"} onclick={() => (activeKind = "media")} disabled={running}>
        Media ({counts.media})
      </button>
    </div>
    <div class="batch-tools">
      <button type="button" class="btn-outline" onclick={() => pickInput(false)} disabled={running}>Add files…</button>
      <button type="button" class="btn-outline" onclick={() => pickInput(true)} disabled={running}>Add folder…</button>
      <button type="button" class="btn-outline" onclick={clearQueue} disabled={running || !files.length}>Clear</button>
    </div>
  </div>

  <div class="batch-body">
    <section class="batch-queue" aria-label="Batch queue" ondragover={(event) => event.preventDefault()} ondrop={onDrop}>
      {#if activeFiles.length}
        <ul>
          {#each activeFiles as item (item.id)}
            <li>
              <span class="batch-name">{item.name}</span>
              <span class="batch-size">{formatBytes(item.size)}</span>
              <button type="button" aria-label={`Remove ${item.name}`} onclick={() => removeItem(item)} disabled={running}>×</button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="batch-empty">Add images or media files to start a batch.</p>
      {/if}
    </section>

    <aside class="batch-settings">
      {#if activeKind === "images"}
        <p class="batch-section">Image operation</p>
        <label class="batch-field">Action
          <select bind:value={imageAction} disabled={running}>
            <option value="resize">Resize</option>
            <option value="convert">Convert</option>
          </select>
        </label>
        {#if imageAction === "resize"}
          <label class="batch-field">Mode
            <select bind:value={imageMode} disabled={running}>
              <option value="pixels">Pixels</option>
              <option value="percent">Percent</option>
            </select>
          </label>
          {#if imageMode === "percent"}
            <label class="batch-field">Percent <input type="number" min="1" max="1000" bind:value={imagePercent} disabled={running} /></label>
          {:else}
            <div class="batch-row">
              <label class="batch-field">Width <input type="number" min="1" bind:value={imageWidth} disabled={running} /></label>
              <label class="batch-field">Height <input type="number" min="1" bind:value={imageHeight} disabled={running} /></label>
            </div>
            <label class="batch-check"><input type="checkbox" bind:checked={imagePreserve} disabled={running} /> Keep proportions</label>
            <label class="batch-check"><input type="checkbox" bind:checked={imageAllowUpscale} disabled={running} /> Allow upscaling</label>
          {/if}
        {/if}
        <label class="batch-field">Output format
          <select bind:value={imageFormat} disabled={running}>
            {#each IMAGE_FORMATS as format}<option value={format}>{format === "source" ? "Same as source" : format.toUpperCase()}</option>{/each}
          </select>
        </label>
        {#if ["jpg", "webp", "avif"].includes(imageFormat)}
          <label class="batch-field">Quality <input type="range" min="40" max="100" bind:value={imageQuality} disabled={running} /><span>{imageQuality}%</span></label>
        {/if}
      {:else}
        <p class="batch-section">Media operation</p>
        <label class="batch-field">Action
          <select bind:value={mediaAction} disabled={running}>
            <option value="compress">Compress</option>
            <option value="resize">Resize</option>
            <option value="rotate">Rotate / flip</option>
            <option value="speed">Change speed</option>
            <option value="convert">Convert</option>
          </select>
        </label>
        {#if mediaAction === "compress"}
          <label class="batch-field">Quality
            <select bind:value={mediaQuality} disabled={running}>
              <option value="smaller">Smaller file</option>
              <option value="balanced">Balanced</option>
              <option value="better">Better quality</option>
            </select>
          </label>
          <label class="batch-field">Maximum height <input type="number" min="0" step="2" bind:value={mediaMaxHeight} disabled={running} /></label>
        {:else if mediaAction === "resize"}
          <label class="batch-field">Mode
            <select bind:value={mediaMode} disabled={running}>
              <option value="percent">Percent</option>
              <option value="pixels">Pixels</option>
            </select>
          </label>
          {#if mediaMode === "percent"}
            <label class="batch-field">Percent <input type="number" min="1" max="1000" bind:value={mediaPercent} disabled={running} /></label>
          {:else}
            <div class="batch-row">
              <label class="batch-field">Width <input type="number" min="1" bind:value={mediaWidth} disabled={running} /></label>
              <label class="batch-field">Height <input type="number" min="1" bind:value={mediaHeight} disabled={running} /></label>
            </div>
            <label class="batch-check"><input type="checkbox" bind:checked={mediaPreserve} disabled={running} /> Keep proportions</label>
            <label class="batch-check"><input type="checkbox" bind:checked={mediaAllowUpscale} disabled={running} /> Allow upscaling</label>
          {/if}
        {:else if mediaAction === "rotate"}
          <label class="batch-field">Rotation
            <select bind:value={mediaQuarter} disabled={running}>
              <option value={1}>90° clockwise</option>
              <option value={2}>180°</option>
              <option value={3}>90° counter-clockwise</option>
              <option value={0}>None</option>
            </select>
          </label>
          <label class="batch-check"><input type="checkbox" bind:checked={mediaFlipH} disabled={running} /> Flip horizontal</label>
          <label class="batch-check"><input type="checkbox" bind:checked={mediaFlipV} disabled={running} /> Flip vertical</label>
        {:else if mediaAction === "speed"}
          <label class="batch-field">Speed
            <select bind:value={mediaSpeed} disabled={running}>
              <option value={0.5}>0.5×</option>
              <option value={0.75}>0.75×</option>
              <option value={1.25}>1.25×</option>
              <option value={1.5}>1.5×</option>
              <option value={2}>2×</option>
            </select>
          </label>
        {:else}
          <label class="batch-field">Format
            <select bind:value={mediaConvertFormat} disabled={running}>
              {#each MEDIA_FORMATS as format}<option value={format}>{format.toUpperCase()}</option>{/each}
            </select>
          </label>
        {/if}
      {/if}

      <p class="batch-section">Destination</p>
      <div class="batch-destination">
        <span>{directory ? directory.name : "Workspace"}</span>
        <button type="button" class="btn-outline" onclick={chooseDirectory} disabled={running}>Choose folder…</button>
        {#if directory}<button type="button" class="linkbtn" onclick={backToWorkspace} disabled={running}>Use workspace</button>{/if}
      </div>

      <div class="batch-run">
        {#if running}
          <button type="button" class="btn-outline" onclick={cancel}>Cancel</button>
        {:else}
          <button type="button" class="btn-primary" onclick={run} disabled={!activeFiles.length}>Run batch</button>
        {/if}
      </div>
      {#if status}<p class="batch-status" role="status" aria-live="polite">{status}</p>{/if}
    </aside>
  </div>
</div>

<style>
  .batch { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--bg-canvas); }
  .batch-head { display: flex; align-items: center; gap: 12px; flex: none; padding: 8px 14px; border-bottom: 1px solid var(--border-subtle); background: var(--bg-surface); }
  .batch-kinds { display: flex; gap: 2px; }
  .batch-kinds button { height: 30px; padding: 0 12px; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--text-secondary); font: inherit; font-size: 12px; cursor: pointer; }
  .batch-kinds button.active { border-color: var(--border-subtle); background: var(--bg-subtle); color: var(--text-primary); font-weight: 600; }
  .batch-kinds button:focus-visible, .batch-tools button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .batch-tools { display: flex; gap: 6px; margin-left: auto; }
  .batch-tools .btn-outline { height: 30px; font-size: 12px; }
  .batch-body { flex: 1; min-height: 0; display: flex; }
  .batch-queue { flex: 1; min-width: 0; overflow: auto; padding: 12px 14px; }
  .batch-queue ul { list-style: none; margin: 0; padding: 0; }
  .batch-queue li { display: flex; align-items: center; gap: 10px; padding: 7px 8px; border-bottom: 1px solid var(--border-subtle); font-size: 12px; }
  .batch-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .batch-size { flex: none; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
  .batch-queue li button { width: 24px; height: 24px; border: 0; border-radius: 3px; background: transparent; color: var(--text-secondary); cursor: pointer; }
  .batch-queue li button:hover { background: var(--bg-subtle); color: var(--text-primary); }
  .batch-empty { margin: 24px 0; color: var(--text-secondary); font-size: 13px; }
  .batch-settings { width: 300px; flex: none; overflow: auto; padding: 12px 14px; border-left: 1px solid var(--border-subtle); background: var(--bg-surface); }
  .batch-section { margin: 12px 0 6px; color: var(--text-secondary); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; }
  .batch-section:first-child { margin-top: 0; }
  .batch-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; color: var(--text-secondary); font-size: 11px; }
  .batch-field input, .batch-field select { width: 100%; height: 30px; padding: 0 7px; border: 1px solid var(--control-border); border-radius: 4px; background: var(--bg-surface); color: var(--text-primary); font: inherit; font-size: 12px; }
  .batch-field input[type="range"] { height: auto; padding: 0; }
  .batch-row { display: flex; gap: 8px; }
  .batch-row .batch-field { flex: 1; }
  .batch-check { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; color: var(--text-secondary); font-size: 11px; }
  .batch-destination { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--text-secondary); }
  .batch-destination .btn-outline { height: 30px; font-size: 12px; }
  .batch-run { margin-top: 14px; }
  .batch-run .btn-primary, .batch-run .btn-outline { width: 100%; height: 34px; }
  .batch-status { margin: 10px 0 0; color: var(--text-secondary); font-size: 12px; }
  @media (max-width: 760px) {
    .batch-body { flex-direction: column; }
    .batch-settings { width: 100%; border-left: 0; border-top: 1px solid var(--border-subtle); }
  }
</style>
