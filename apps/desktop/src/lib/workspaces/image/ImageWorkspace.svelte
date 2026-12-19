<script lang="ts">
  import { isCompact } from "../layout";
  import { onDestroy, onMount, tick } from "svelte";
  import type {
    ImageDoc,
    ImageEdit,
    ImageHost,
    ImageSnapshot,
    WorkspaceMenuItem,
  } from "../contracts";
  import { ACTIONS, copyName, undoLabel } from "../../vocabulary.ts";
  import { canStripMetadata } from "./metadata";
  import { isReadOnly, MAX_EDIT_SIDE } from "./limits";
  import MediaCropOverlay from "../media/MediaCropOverlay.svelte";
  import type { CropRect } from "../../media/media";

  export let doc: ImageDoc;
  export let host: ImageHost;
  export let showFooter = true;
  /** Told whenever Undo, Redo or the edited state change, for menu enabled states. */
  export let onHistory: (state: { undo: string | null; redo: string | null; edited: boolean }) => void = () => {};

  const FORMATS = [
    { ext: "png", label: "PNG" },
    { ext: "jpg", label: "JPEG" },
    { ext: "webp", label: "WebP" },
    { ext: "avif", label: "AVIF" },
    { ext: "bmp", label: "BMP" },
    { ext: "tiff", label: "TIFF" },
    { ext: "gif", label: "GIF" },
    { ext: "ico", label: "ICO" },
  ];

  let initial: ImageSnapshot | null = null;
  let state: ImageSnapshot | null = null;
  // Each step keeps what it undoes, for "Undo Crop".
  let history: Array<{ snap: ImageSnapshot; label: string }> = [];
  let future: Array<{ snap: ImageSnapshot; label: string }> = [];
  let loading = true;
  let error = "";
  let progressLabel = "";
  let openController: AbortController | undefined;
  let working = false;
  let mode: "fit" | "actual" = "fit";
  let tool: "resize" | "crop" | "compress" | "export" | null = null;
  // Compress: a preset or a target size, with a live estimate.
  let compressPreset: "smaller" | "balanced" | "best" | "target" = "balanced";
  let targetKb = 200;
  let estimate: number | null = null;
  let estimating = false;
  let estimateTimer: ReturnType<typeof setTimeout> | undefined;
  let estimateRun = 0;
  let compressQuality = 75;
  // Compare: hold the button or \ to see the original.
  let comparing = false;
  const PRESET_QUALITY = { smaller: 55, balanced: 75, best: 90 } as const;
  const EXPORT_KEY = "editfiles.image.exportFormat";
  let targetWidth = 0;
  let targetHeight = 0;
  let lockRatio = true;
  let resizeMode: "pixels" | "percent" = "pixels";
  let resizePercent = 100;
  let format = "png";
  let quality = 85;
  let cropX = 0;
  let cropY = 0;
  let cropW = 0;
  let cropH = 0;
  let image: HTMLImageElement | undefined;
  let canvasEl: HTMLDivElement | undefined;
  // Where the rendered image sits inside the canvas; the crop overlay covers exactly that.
  let imageBox = { left: 0, top: 0, width: 0, height: 0 };
  let resizeObserver: ResizeObserver | undefined;
  let cropKey = "";
  let rootEl: HTMLDivElement | undefined;
  let railEl: HTMLElement | undefined;
  // At COMPACT_MAX (workspaces/layout.ts) and below, the panel overlays as a drawer or sheet (docs/VISUAL_AUDIT.md 2.3).
  const overlaysPanel = () => isCompact(rootEl);

  $: width = state?.width ?? 0;
  $: height = state?.height ?? 0;
  $: readOnly = isReadOnly(state);
  $: formatLabel = state?.format ?? doc.ext.toUpperCase();
  $: workingBytes = state?.bytes ?? 0;
  $: cropOutside =
    cropX < 0 ||
    cropY < 0 ||
    cropW < 1 ||
    cropH < 1 ||
    cropX + cropW > width ||
    cropY + cropH > height;
  $: cropKey = `${tool}|${mode}|${width}|${height}|${cropX}|${cropY}|${cropW}|${cropH}|${image ? 1 : 0}`;
  $: if (cropKey) tick().then(syncCropRect);

  function formatBytes(value: number | string): string {
    if (typeof value === "string") return value;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  }

  function syncCropRect() {
    if (!image || !canvasEl || tool !== "crop") return;
    imageBox = {
      left: image.offsetLeft + image.clientLeft,
      top: image.offsetTop + image.clientTop,
      width: image.clientWidth,
      height: image.clientHeight,
    };
  }

  // The crop in pixels, as the shared overlay's 0–1 rectangle and back. The displayed image
  // may be a smaller preview, so the real size comes from the snapshot, not naturalWidth.
  $: cropNatural = { w: width || image?.naturalWidth || 0, h: height || image?.naturalHeight || 0 };
  $: cropFraction = cropKey && cropNatural.w && cropNatural.h
    ? (() => {
        const x = Math.max(0, Math.min(cropX, cropNatural.w));
        const y = Math.max(0, Math.min(cropY, cropNatural.h));
        return {
          x: x / cropNatural.w,
          y: y / cropNatural.h,
          width: Math.max(0, Math.min(cropW, cropNatural.w - x)) / cropNatural.w,
          height: Math.max(0, Math.min(cropH, cropNatural.h - y)) / cropNatural.h,
        };
      })()
    : { x: 0, y: 0, width: 1, height: 1 };

  function dragCrop(next: CropRect) {
    if (!cropNatural.w || !cropNatural.h) return;
    cropX = Math.round(next.x * cropNatural.w);
    cropY = Math.round(next.y * cropNatural.h);
    cropW = Math.round(next.width * cropNatural.w);
    cropH = Math.round(next.height * cropNatural.h);
  }

  function openTool(next: "resize" | "crop" | "compress" | "export") {
    if (!state || readOnly) return;
    const wasOpen = tool !== null;
    tool = next;
    // Over the image (drawer or sheet), focus moves into the panel.
    if (!wasOpen && overlaysPanel()) {
      void tick().then(() =>
        rootEl?.querySelector<HTMLElement>(".image-inspector .image-inspector-body :is(button, input, select):not(:disabled)")?.focus(),
      );
    }
    targetWidth = state.width;
    targetHeight = state.height;
    resizeMode = "pixels";
    resizePercent = 100;
    lockRatio = true;
    cropX = 0;
    cropY = 0;
    cropW = state.width;
    cropH = state.height;
    quality = 85;
    if (next === "export") void chooseExportFormat();
    if (next === "compress") queueEstimate();
  }

  /** Export preselects the last format used; the first time, PNG for images with
   *  transparency and JPEG for the rest. */
  async function chooseExportFormat() {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(EXPORT_KEY);
    } catch {
      saved = null;
    }
    if (saved && FORMATS.some((item) => item.ext === saved)) {
      format = saved;
      return;
    }
    format = (await hasTransparency()) ? "png" : "jpg";
  }

  async function hasTransparency(): Promise<boolean> {
    if (!state || ["jpg", "jpeg"].includes(state.ext)) return false;
    try {
      const probe = new Image();
      probe.crossOrigin = "anonymous";
      probe.src = state.ref;
      await probe.decode();
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const context = canvas.getContext("2d");
      if (!context) return false;
      context.drawImage(probe, 0, 0, 64, 64);
      const data = context.getImageData(0, 0, 64, 64).data;
      for (let index = 3; index < data.length; index += 4) if (data[index] < 255) return true;
      return false;
    } catch {
      return ["png", "gif", "webp", "ico", "svg"].includes(state.ext);
    }
  }

  $: compressible = ["jpg", "jpeg", "png", "webp", "avif"].includes(state?.ext ?? "");

  function queueEstimate() {
    clearTimeout(estimateTimer);
    estimate = null;
    if (!host.estimate || !state || !compressible) return;
    estimateTimer = setTimeout(() => void runEstimate(), 250);
  }

  /** Estimate a preset, or search for the quality that meets the target size. */
  async function runEstimate() {
    if (!host.estimate || !state) return;
    const run = ++estimateRun;
    const base = state;
    estimating = true;
    try {
      if (compressPreset === "target") {
        const goal = Math.max(1, targetKb) * 1024;
        let low = 10;
        let high = 95;
        let best = low;
        let bestSize = await host.estimate(base, { kind: "compress", quality: low });
        for (let step = 0; step < 5 && low <= high; step++) {
          const middle = Math.round((low + high) / 2);
          const size = await host.estimate(base, { kind: "compress", quality: middle });
          if (run !== estimateRun) return;
          if (size <= goal) {
            best = middle;
            bestSize = size;
            low = middle + 1;
          } else high = middle - 1;
        }
        compressQuality = best;
        estimate = bestSize;
      } else {
        compressQuality = PRESET_QUALITY[compressPreset];
        const size = await host.estimate(base, { kind: "compress", quality: compressQuality });
        if (run !== estimateRun) return;
        estimate = size;
      }
    } catch (err) {
      if (run === estimateRun) host.notify(err instanceof Error ? err.message : "The size could not be estimated.");
    } finally {
      if (run === estimateRun) estimating = false;
    }
  }

  function applyCompress() {
    if (!state) return;
    const before = state.bytes;
    void edit({ kind: "compress", quality: compressQuality }, "Compress").then(() => {
      if (state && state.bytes !== before) host.notify(`Compressed from ${formatBytes(before)} to ${formatBytes(state.bytes)}.`);
    });
  }

  async function exportImage() {
    if (!state) return;
    try {
      localStorage.setItem(EXPORT_KEY, format);
    } catch {
      // Private browsing: the choice is not remembered.
    }
    const stem = doc.name.replace(/\.[^.]+$/, "");
    const name = `${stem}.${format}`;
    working = true;
    try {
      if (host.exportCopy) await host.exportCopy(state, { kind: "encode", format, quality }, name);
      else await host.saveCopy(state, name);
      tool = null;
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The image could not be exported.");
    } finally {
      working = false;
    }
  }

  function changeWidth(event: Event) {
    targetWidth = Math.max(
      1,
      Math.min(MAX_EDIT_SIDE, Math.round(Number((event.currentTarget as HTMLInputElement).value) || 1)),
    );
    if (lockRatio && width && height) {
      targetHeight = Math.max(1, Math.round(targetWidth * (height / width)));
    }
  }

  function changeHeight(event: Event) {
    targetHeight = Math.max(
      1,
      Math.min(MAX_EDIT_SIDE, Math.round(Number((event.currentTarget as HTMLInputElement).value) || 1)),
    );
    if (lockRatio && width && height) {
      targetWidth = Math.max(1, Math.round(targetHeight * (width / height)));
    }
  }

  function push(next: ImageSnapshot, label: string) {
    if (state) history = [...history, { snap: state, label }];
    future = [];
    state = next;
  }

  /** Apply a tool to the open image; `label` names the Undo step ("Crop"). */
  async function edit(spec: ImageEdit, label: string) {
    if (working || !state) return;
    if (readOnly) {
      host.notify(state.note ?? "This image opens read-only.");
      return;
    }
    const base = state;
    working = true;
    try {
      const next = await host.edit(base, spec);
      if (!next) return;
      push(next, label);
      tool = null;
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The image could not be changed.");
    } finally {
      working = false;
    }
  }

  function applyResize() {
    if (!state) return;
    if (resizeMode === "percent") {
      if (resizePercent < 1 || resizePercent > 1000) {
        host.notify("Choose a resize percentage between 1 and 1000.");
        return;
      }
    } else if (
      targetWidth < 1 ||
      targetHeight < 1 ||
      targetWidth > MAX_EDIT_SIDE ||
      targetHeight > MAX_EDIT_SIDE
    ) {
      host.notify(`Choose a size below ${MAX_EDIT_SIDE} pixels per side.`);
      return;
    }
    void edit(
      {
        kind: "resize",
        mode: resizeMode,
        width: targetWidth,
        height: targetHeight,
        percent: resizePercent,
        lock: lockRatio,
      },
      "Resize",
    );
  }

  function applyCrop() {
    if (cropOutside) {
      host.notify("Choose a crop inside the image.");
      return;
    }
    void edit(
      { kind: "crop", x: Math.round(cropX), y: Math.round(cropY), width: Math.round(cropW), height: Math.round(cropH) },
      "Crop",
    );
  }

  function rotate(turns: 1 | 2 | 3) {
    void edit(
      { kind: "rotate", turns },
      "Rotate",
    );
  }

  function flip(axis: "x" | "y") {
    void edit(
      { kind: "rotate", turns: 0, flipX: axis === "x", flipY: axis === "y" },
      "Flip",
    );
  }

  async function strip() {
    if (working || !state) return;
    if (readOnly) {
      host.notify(state.note ?? "This image opens read-only.");
      return;
    }
    const base = state;
    working = true;
    try {
      const next = await host.stripMetadata(base);
      if (!next) return;
      push(next, "Strip Metadata");
      if (next.note) host.notify(next.note);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The metadata could not be removed.");
    } finally {
      working = false;
    }
  }

  function undo() {
    if (!history.length || !state) return;
    const previous = history[history.length - 1];
    history = history.slice(0, -1);
    future = [{ snap: state, label: previous.label }, ...future];
    state = previous.snap;
  }

  function redo() {
    if (!future.length || !state) return;
    const next = future[0];
    future = future.slice(1);
    history = [...history, { snap: state, label: next.label }];
    state = next.snap;
  }

  export function historyLabels(): { undo: string | null; redo: string | null } {
    return { undo: history.at(-1)?.label ?? null, redo: future[0]?.label ?? null };
  }

  /** Back to the opened image. Undo brings the edits back. */
  async function revertImage() {
    if (!initial || !state || state === initial) return;
    try {
      await host.revert?.();
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The original could not be restored.");
      return;
    }
    push(initial, "Revert");
    tool = null;
    host.notify("Back to the original. Undo brings your edits back.");
  }

  async function saveImage(): Promise<boolean> {
    if (!state) return false;
    if (!host.save) {
      await saveImageCopy();
      return false;
    }
    try {
      const saved = await host.save(state);
      if (saved) initial = state;
      return saved;
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The image could not be saved.");
      return false;
    }
  }

  async function saveImageCopy(name?: string) {
    if (!state) return;
    try {
      await host.saveCopy(state, name ?? copyName(doc.name, state.ext));
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The copy could not be written.");
    }
  }

  export async function copyImage() {
    if (!host.copyImage || !state) return;
    await host.copyImage(state);
  }

  function closeTool() {
    const overlaid = overlaysPanel();
    const was = tool;
    tool = null;
    // Focus goes back to the control that opened the panel.
    if (overlaid) {
      void tick().then(() => {
        const opener = was === "export"
          ? rootEl?.querySelector<HTMLElement>(".image-export")
          : railEl?.querySelector<HTMLElement>(`[data-tool="${was}"]`);
        (opener ?? canvasEl)?.focus();
      });
    }
  }

  function imageMenu(event: MouseEvent) {
    if (!host.showMenu) return;
    event.preventDefault();
    event.stopPropagation();
    const items: WorkspaceMenuItem[] = [];
    if (host.copyImage) {
      items.push({ label: ACTIONS.copyImage, icon: "copy", shortcut: "⌘C", action: () => void copyImage() });
    }
    items.push({ label: ACTIONS.saveCopy, icon: "save", action: () => void saveImageCopy() });
    items.push({ label: ACTIONS.export, icon: "export", action: () => openTool("export") });
    items.push({ separator: true });
    items.push({ label: "Zoom to Fit", icon: "fit", action: () => (mode = "fit") });
    // A variant of zoom: no icon of its own (docs/VISUAL_AUDIT.md 2.11 R2).
    items.push({ label: "Actual Size", action: () => (mode = "actual") });
    host.showMenu(event.clientX, event.clientY, items);
  }

  /** Export… (⇧⌘E): another format, as a new file. */
  export function openExport() {
    if (readOnly) return;
    openTool("export");
  }

  function canvasKeydown(event: KeyboardEvent) {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "c" && host.copyImage) {
      event.preventDefault();
      void copyImage();
    } else if (event.key === "\\" && !event.repeat && initial && state !== initial) {
      event.preventDefault();
      comparing = true;
    }
  }

  function canvasKeyup(event: KeyboardEvent) {
    if (event.key === "\\") comparing = false;
  }

  export function setMode(next: "fit" | "actual") {
    mode = next;
  }

  export function save(): Promise<boolean> {
    return saveImage();
  }

  /** Save a Copy…, or a download under `name`. */
  export function saveCopy(name?: string): Promise<void> {
    return saveImageCopy(name);
  }

  export function revert(): Promise<void> {
    return revertImage();
  }

  export function isEdited(): boolean {
    return Boolean(state && initial && state !== initial);
  }

  export function undoActive() {
    undo();
  }

  export function redoActive() {
    redo();
  }

  // Labels ("Crop") reach the Mac menu bar; "" means a step with no name, null none.
  // The host's decode note without its "original is untouched" sentence: the footer says that.
  $: barNote = state?.note?.replace(/\s*The original[^.]*untouched\.\s*$/, "") ?? "";
  // Edits since the opened image; a revert counts as back to untouched.
  $: editCount = state && initial && state !== initial ? history.length : 0;
  $: onHistory({ undo: history.length ? history.at(-1)?.label ?? "" : null, redo: future.length ? future[0]?.label ?? "" : null, edited: Boolean(state && initial && state !== initial) });

  /** Runs a Tools menu command; TOOL_IDS.image in capabilities.ts lists them. */
  export function runTool(id: string) {
    if (id === "rotate-left") rotate(3);
    else if (id === "rotate-right") rotate(1);
    else if (id === "resize" || id === "crop" || id === "compress") openTool(id);
    else if (id === "strip-metadata") void strip();
    else if (id === "flip-horizontal") flip("x");
    else if (id === "flip-vertical") flip("y");
  }

  onMount(async () => {
    openController = new AbortController();
    try {
      const first = await host.open({
        signal: openController.signal,
        onProgress: (progress) => {
          progressLabel = progress.label;
        },
      });
      initial = first;
      state = first;
    } catch (err) {
      error = openController.signal.aborted
        ? "Cancelled."
        : err instanceof Error
          ? err.message
          : "This image could not be read.";
    } finally {
      loading = false;
      progressLabel = "";
      openController = undefined;
    }
  });

  onMount(() => {
    if (!canvasEl) return;
    resizeObserver = new ResizeObserver(() => syncCropRect());
    resizeObserver.observe(canvasEl);
    return () => resizeObserver?.disconnect();
  });

  onDestroy(() => {
    openController?.abort();
    resizeObserver?.disconnect();
    clearTimeout(estimateTimer);
    host.dispose?.();
  });
</script>

<!-- Rail, image, then the tool panel docked on the right like the media inspector
     (docs/VISUAL_AUDIT.md 2.5). The rail holds tools; file facts are in the footer (2.6).
     Tools that can never apply to this file are hidden. Narrow layouts follow the window's
     width (2.3): the rail becomes a strip of icon buttons and the panel a drawer or sheet. -->
<div class="desk-image" bind:this={rootEl}>
  <aside class="desk-image-rail side-rail ws-rail" data-narrow="strip" aria-label="Image tools" bind:this={railEl}>
    <h2 class="side-rail-heading">Tools</h2>
    {#if !readOnly}
      <button type="button" class="side-rail-row ws-rail-tool" class:active={tool === "resize"} data-tool="resize" title="Resize" onclick={() => openTool("resize")}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-resize"></use></svg><span class="ws-label">Resize</span>
      </button>
      <button type="button" class="side-rail-row ws-rail-tool" class:active={tool === "crop"} data-tool="crop" title="Crop" onclick={() => openTool("crop")}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-crop"></use></svg><span class="ws-label">Crop</span>
      </button>
      <button type="button" class="side-rail-row ws-rail-tool" title="Rotate Left" onclick={() => rotate(3)} disabled={working}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-arrow-counter-clockwise"></use></svg><span class="ws-label">Rotate Left</span>
      </button>
      <button type="button" class="side-rail-row ws-rail-tool" title="Rotate Right" onclick={() => rotate(1)} disabled={working}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-rotate"></use></svg><span class="ws-label">Rotate Right</span>
      </button>
      <button type="button" class="side-rail-row ws-rail-tool" title="Flip Horizontal" onclick={() => flip("x")} disabled={working}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-flip-horizontal"></use></svg><span class="ws-label">Flip Horizontal</span>
      </button>
      <button type="button" class="side-rail-row ws-rail-tool" title="Flip Vertical" onclick={() => flip("y")} disabled={working}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-flip-vertical"></use></svg><span class="ws-label">Flip Vertical</span>
      </button>
      {#if compressible}
        <button type="button" class="side-rail-row ws-rail-tool" class:active={tool === "compress"} data-tool="compress" title="Compress" onclick={() => openTool("compress")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-compress"></use></svg><span class="ws-label">Compress</span>
        </button>
      {/if}
      {#if canStripMetadata(state?.ext ?? doc.ext)}
        <button type="button" class="side-rail-row ws-rail-tool" title="Strip Metadata" onclick={() => void strip()} disabled={working}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-shield"></use></svg><span class="ws-label">Strip Metadata</span>
        </button>
      {/if}
    {:else}
      <p class="side-rail-empty">{state?.note ?? "This image opens read-only."}</p>
    {/if}
    <!-- History rows stay off the narrow strip: Undo and Redo are in the Edit menu and ⌘Z. -->
    <h2 class="side-rail-heading">History</h2>
    <button type="button" class="side-rail-row" onclick={undo} disabled={!history.length} title="⌘Z">
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-undo"></use></svg>{undoLabel("undo", history.at(-1)?.label)}
    </button>
    <button type="button" class="side-rail-row" onclick={redo} disabled={!future.length} title="⇧⌘Z">
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-redo"></use></svg>{undoLabel("redo", future[0]?.label)}
    </button>
    <button type="button" class="side-rail-row" onclick={() => void revertImage()} disabled={state === initial}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-recent"></use></svg>{ACTIONS.revert}
    </button>
  </aside>

  <section class="desk-image-stage">
    <div class="desk-image-bar">
      <!-- A file-specific note (an SVG is rasterized) replaces the general one: the rail holds
           tools only (2.5). -->
      <span class="bar-note" title={comparing ? undefined : state?.note}>{comparing ? "Showing the original" : barNote ? barNote : "Rendered from the local file. Nothing is uploaded."}</span>
      <span class="desk-image-bar-tools">
      <button
        type="button"
        class="btn-tool"
        class:active={comparing}
        aria-pressed={comparing}
        disabled={!initial || state === initial}
        title="Hold to see the original (or hold \)"
        onpointerdown={() => (comparing = true)}
        onpointerup={() => (comparing = false)}
        onpointerleave={() => (comparing = false)}
        onkeydown={(event) => { if (event.key === " " || event.key === "Enter") { event.preventDefault(); comparing = true; } }}
        onkeyup={() => (comparing = false)}
      >Compare</button>
      {#if host.copyImage}
        <button type="button" class="btn-tool" onclick={() => void copyImage()} disabled={!state} title={`${ACTIONS.copyImage} (⌘C)`}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-copy"></use></svg><span class="ws-label">{ACTIONS.copyImage}</span>
        </button>
      {/if}
      <button type="button" class="btn-tool image-export" onclick={() => openTool("export")} disabled={!state || readOnly} title={readOnly ? state?.note : ACTIONS.export}>{ACTIONS.export}</button>
      <span class="seg-group" role="group" aria-label="Zoom">
        <button type="button" class:active={mode === "fit"} aria-pressed={mode === "fit"} onclick={() => (mode = "fit")}>Fit</button>
        <button type="button" class:active={mode === "actual"} aria-pressed={mode === "actual"} title="Actual size" onclick={() => (mode = "actual")}>100%</button>
      </span>
      </span>
    </div>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div bind:this={canvasEl} class="desk-image-canvas" class:actual={mode === "actual"} role="region" aria-label="Image preview" tabindex="0" onkeydown={canvasKeydown} onkeyup={canvasKeyup}>
      {#if loading}
        <p class="desk-empty">
          {progressLabel || "Reading the image…"}
          {#if openController && !openController.signal.aborted}
            <button type="button" class="btn-tool image-open-cancel" onclick={() => openController?.abort()}>Cancel</button>
          {/if}
        </p>
      {:else if error}
        <p class="desk-empty">{error}</p>
      {:else if state}
        <img bind:this={image} src={comparing && initial ? initial.ref : state.ref} alt={comparing ? `${doc.name}, original` : doc.name} draggable="false" oncontextmenu={imageMenu} />
        {#if tool === "crop" && imageBox.width > 0.5 && imageBox.height > 0.5}
          <!-- The same crop overlay as video (2.15): drag the box or its corners. -->
          <div
            class="image-crop-frame"
            style={`left:${imageBox.left}px;top:${imageBox.top}px;width:${imageBox.width}px;height:${imageBox.height}px`}
          >
            <MediaCropOverlay rect={cropFraction} onchange={dragCrop} />
          </div>
        {/if}
      {/if}
    </div>
  </section>

  {#if tool}
    {@const toolTitle = tool === "resize" ? "Resize image" : tool === "crop" ? "Crop image" : tool === "compress" ? "Compress image" : "Export image"}
    <!-- Only shown where the panel overlays (workspaces/layout.css). -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="ws-scrim" role="presentation" onclick={closeTool}></div>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <aside
      class="image-inspector ws-panel"
      aria-label={toolTitle}
      onkeydown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          closeTool();
        }
      }}
    >
      <div class="image-inspector-head">
        <h2>{toolTitle}</h2>
        <button type="button" class="panel-close" title="Close" aria-label="Close" onclick={closeTool}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-close"></use></svg>
        </button>
      </div>
      <div class="image-inspector-body">
        {#if tool === "resize"}
          <div class="seg-group segwide" role="group" aria-label="Resize by">
            <button type="button" class:active={resizeMode === "pixels"} aria-pressed={resizeMode === "pixels"} onclick={() => (resizeMode = "pixels")}>Pixels</button>
            <button type="button" class:active={resizeMode === "percent"} aria-pressed={resizeMode === "percent"} onclick={() => (resizeMode = "percent")}>Percent</button>
          </div>
          {#if resizeMode === "pixels"}
            <div class="desk-image-field-row">
              <label>Width <input type="number" min="1" max={MAX_EDIT_SIDE} value={targetWidth} oninput={changeWidth} /></label>
              <label>Height <input type="number" min="1" max={MAX_EDIT_SIDE} value={targetHeight} oninput={changeHeight} /></label>
            </div>
            <label class="desk-image-check"><input type="checkbox" bind:checked={lockRatio} /> Keep proportions</label>
          {:else}
            <label class="desk-image-field">Scale
              <input type="range" min="1" max="400" bind:value={resizePercent} style={`--range-progress:${((resizePercent - 1) / 399) * 100}%`} />
              <span>{resizePercent}%</span>
            </label>
          {/if}
          <p class="desk-image-hint">Original: {width} × {height}</p>
        {:else if tool === "crop"}
          <p class="desk-image-hint">Drag the box on the image, or enter pixels.</p>
          <div class="desk-image-field-row">
            <label>X <input type="number" min="0" max={width} bind:value={cropX} /></label>
            <label>Y <input type="number" min="0" max={height} bind:value={cropY} /></label>
          </div>
          <div class="desk-image-field-row">
            <label>Width <input type="number" min="1" max={width} bind:value={cropW} /></label>
            <label>Height <input type="number" min="1" max={height} bind:value={cropH} /></label>
          </div>
          <p class="desk-image-hint" class:invalid={cropOutside}>
            {cropOutside ? "Crop must stay inside the image." : `Crop area inside ${width} × ${height} px`}
          </p>
        {:else if tool === "compress"}
          <div class="seg-group segwide" role="group" aria-label="Compression">
            {#each [["smaller", "Smaller"], ["balanced", "Balanced"], ["best", "Best quality"], ["target", "Size"]] as [id, label]}
              <button type="button" class:active={compressPreset === id} aria-pressed={compressPreset === id}
                onclick={() => { compressPreset = id as typeof compressPreset; queueEstimate(); }}>{label}</button>
            {/each}
          </div>
          {#if compressPreset === "target"}
            <label class="desk-image-field">Target size (KB)
              <input type="number" min="1" bind:value={targetKb} oninput={queueEstimate} />
            </label>
          {/if}
          <p class="desk-image-hint" aria-live="polite">
            {#if estimating}Estimating…{:else if estimate !== null}About {formatBytes(estimate)}, now {formatBytes(workingBytes)}{#if estimate >= workingBytes}. This image is already small; it won't get smaller.{/if}{/if}
            {#if state?.ext === "png"}<br />PNG keeps its format with a reduced colour palette; transparency stays.{/if}
          </p>
        {:else}
          <label class="desk-image-field">Format
            <select bind:value={format}>
              {#each FORMATS as item}<option value={item.ext}>{item.label}</option>{/each}
            </select>
          </label>
          {#if ["jpg", "webp", "avif"].includes(format)}
            <label class="desk-image-field">Quality
              <input type="range" min="40" max="100" bind:value={quality} style={`--range-progress:${((quality - 40) / 60) * 100}%`} />
              <span>{quality}%</span>
            </label>
          {/if}
          <p class="desk-image-hint">{width} × {height}. A new file; this window keeps the image as it is.</p>
        {/if}
      </div>
      <div class="image-inspector-foot">
        {#if tool === "resize"}
          <button type="button" class="desk-image-apply" disabled={working} onclick={applyResize}>{working ? "Working…" : "Apply Resize"}</button>
        {:else if tool === "crop"}
          <button type="button" class="desk-image-apply" disabled={working} onclick={applyCrop}>{working ? "Working…" : "Apply Crop"}</button>
        {:else if tool === "compress"}
          <button type="button" class="desk-image-apply" disabled={working || estimating} onclick={applyCompress}>{working ? "Working…" : "Compress"}</button>
        {:else}
          <button type="button" class="desk-image-apply" disabled={working} onclick={() => void exportImage()}>{working ? "Working…" : ACTIONS.export}</button>
        {/if}
      </div>
    </aside>
  {/if}
</div>

{#if showFooter}
  <!-- The one footer (2.6). Static facts drop at narrow widths (2.3). -->
  <footer class="desk-window-footer statusbar">
    <span class="statusbar-cell">{width || "—"} × {height || "—"}</span>
    <span class="statusbar-cell ws-foot-opt">{formatBytes(workingBytes)}</span>
    <span class="statusbar-cell ws-foot-opt">{formatLabel}</span>
    <!-- Live state on the right, worded as in media (2.6); the zoom is shown by Fit | 100%. -->
    <span class="statusbar-end">{editCount ? `${editCount} edit${editCount === 1 ? "" : "s"}, original untouched` : "Original untouched"}</span>
  </footer>
{/if}

<style>
  .desk-image {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
  }
  /* Box from .side-rail (app.css); narrow strip from .ws-rail (workspaces/layout.css). */
  .desk-image-stage {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .desk-image-bar {
    height: 40px;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 16px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-size: var(--text-xs);
  }
  .bar-note {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .desk-image-bar-tools { display: flex; align-items: center; gap: 8px; }
  .desk-image-bar-tools .btn-tool { user-select: none; }
  .desk-image-bar-tools .btn-tool.active { background: var(--selection-bg); font-weight: 500; }
  .desk-image-canvas {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 20px;
    display: grid;
    place-items: center;
    background: var(--bg-canvas);
  }
  .desk-image-canvas img {
    display: block;
    max-width: 100%;
    max-height: 100%;
    width: auto;
    height: auto;
    border: 1px solid var(--border-strong);
  }
  .desk-image-canvas.actual {
    display: block;
    place-items: initial;
  }
  .desk-image-canvas.actual img {
    max-width: none;
    max-height: none;
    width: auto;
  }
  .image-crop-frame { position: absolute; z-index: 2; }

  /* Tool panel: box, border and overlay behaviour from .ws-panel. */
  .image-inspector-head {
    height: 40px;
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 8px 0 16px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .image-inspector-head h2 { flex: 1; margin: 0; font-size: var(--text-sm); font-weight: 500; }
  .image-inspector-head .panel-close {
    width: var(--control-sm);
    height: var(--control-sm);
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }
  .image-inspector-head .ico { width: 16px; height: 16px; }
  .image-inspector-head .panel-close:hover { background: var(--bg-subtle); color: var(--text-primary); }
  .image-inspector-body { flex: 1; min-height: 0; overflow: auto; padding: 16px; }
  .image-inspector-foot { flex: none; padding: 12px 16px; border-top: 1px solid var(--border-subtle); background: var(--bg-surface); }
  .segwide { display: flex; width: 100%; margin-bottom: 12px; }
  .segwide > button { flex: 1; padding: 0 6px; }
  .desk-image-field-row { display: flex; gap: 8px; }
  .desk-image-field-row label,
  .desk-image-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 8px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .desk-image-field-row label { flex: 1; }
  .desk-image-field-row input:focus-visible,
  .desk-image-field input:focus-visible,
  .desk-image-field select:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -1px;
  }
  .desk-image-field-row input,
  .desk-image-field input[type="number"],
  .desk-image-field select {
    width: 100%;
    height: var(--control-md);
    padding: 0 8px;
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-xs);
  }
  .desk-image-check { display: flex; align-items: center; gap: 6px; font-size: var(--text-xs); color: var(--text-secondary); }
  .desk-image-hint { margin: 8px 0 10px; font-size: var(--text-xs); line-height: 1.5; color: var(--text-secondary); }
  .desk-image-hint.invalid { color: var(--status-danger); }
  .desk-image-apply {
    width: 100%;
    height: var(--control-md);
    border: 1px solid var(--action-primary);
    border-radius: var(--radius-control);
    background: var(--action-primary);
    color: var(--text-on-action);
    font: inherit;
    font-size: var(--text-xs);
    font-weight: 500;
    cursor: pointer;
  }
  .desk-image-apply:hover:not(:disabled) { background: var(--action-primary-hover); border-color: var(--action-primary-hover); }
  .desk-image-apply:disabled { background: var(--bg-subtle); border-color: var(--border-subtle); color: var(--text-secondary); cursor: default; }
  .desk-empty { color: var(--text-secondary); font-size: var(--text-sm); }
  .desk-empty .image-open-cancel { margin-left: 8px; }
  .side-rail-empty {
    margin: 4px 10px;
    color: var(--text-secondary);
    font-size: var(--text-xs);
    line-height: 1.5;
  }

  /* Narrow: rail strip above the image, panel as a bottom sheet; the bar drops its note
     and keeps Compare, Export… and Fit | 100% on one row. */
  @container workspace (max-width: 600px) {
    .desk-image { flex-direction: column; }
    .bar-note { display: none; }
    .desk-image-bar { justify-content: flex-end; padding: 0 8px; }
    .desk-image-canvas { padding: 12px; }
  }
</style>
