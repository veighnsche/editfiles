<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import type {
    ImageDoc,
    ImageEdit,
    ImageHost,
    ImageSnapshot,
    WorkspaceMenuItem,
  } from "../contracts";
  import { ACTIONS, copyName } from "../../vocabulary.ts";

  export let doc: ImageDoc;
  export let host: ImageHost;
  export let showFooter = true;
  /** Told whenever Undo, Redo or the edited state change, for menu enabled states. */
  export let onHistory: (state: { undo: boolean; redo: boolean; edited: boolean }) => void = () => {};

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
  let history: ImageSnapshot[] = [];
  let future: ImageSnapshot[] = [];
  let loading = true;
  let error = "";
  let working = false;
  let mode: "fit" | "actual" = "fit";
  let tool: "resize" | "convert" | "crop" | null = null;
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
  let cropRect = { left: 0, top: 0, width: 0, height: 0 };
  let resizeObserver: ResizeObserver | undefined;
  let cropKey = "";

  $: width = state?.width ?? 0;
  $: height = state?.height ?? 0;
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
    const naturalW = image.naturalWidth || width;
    const naturalH = image.naturalHeight || height;
    const renderedW = image.clientWidth;
    const renderedH = image.clientHeight;
    if (!naturalW || !naturalH || !renderedW || !renderedH) return;
    const x = Math.max(0, Math.min(cropX, naturalW));
    const y = Math.max(0, Math.min(cropY, naturalH));
    const w = Math.max(0, Math.min(cropW, naturalW - x));
    const h = Math.max(0, Math.min(cropH, naturalH - y));
    cropRect = {
      left: image.offsetLeft + x * (renderedW / naturalW),
      top: image.offsetTop + y * (renderedH / naturalH),
      width: w * (renderedW / naturalW),
      height: h * (renderedH / naturalH),
    };
  }

  function openTool(next: "resize" | "convert" | "crop") {
    if (!state) return;
    tool = next;
    targetWidth = state.width;
    targetHeight = state.height;
    resizeMode = "pixels";
    resizePercent = 100;
    lockRatio = true;
    cropX = 0;
    cropY = 0;
    cropW = state.width;
    cropH = state.height;
    format = state.ext === "jpeg" ? "jpg" : state.ext;
    quality = 85;
  }

  function changeWidth(event: Event) {
    targetWidth = Math.max(
      1,
      Math.min(12000, Math.round(Number((event.currentTarget as HTMLInputElement).value) || 1)),
    );
    if (lockRatio && width && height) {
      targetHeight = Math.max(1, Math.round(targetWidth * (height / width)));
    }
  }

  function changeHeight(event: Event) {
    targetHeight = Math.max(
      1,
      Math.min(12000, Math.round(Number((event.currentTarget as HTMLInputElement).value) || 1)),
    );
    if (lockRatio && width && height) {
      targetWidth = Math.max(1, Math.round(targetHeight * (width / height)));
    }
  }

  function push(next: ImageSnapshot) {
    if (state) history = [...history, state];
    future = [];
    state = next;
  }

  async function edit(spec: ImageEdit, message: string) {
    if (working || !state) return;
    const base = state;
    working = true;
    try {
      const next = await host.edit(base, spec);
      if (!next) return;
      push(next);
      tool = null;
      host.notify(message);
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
      targetWidth > 12000 ||
      targetHeight > 12000 ||
      targetWidth * targetHeight > 40_000_000
    ) {
      host.notify("Choose a size below 12,000 pixels per side and 40 megapixels.");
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
      "Resized the working copy. The original is untouched.",
    );
  }

  function applyCrop() {
    if (cropOutside) {
      host.notify("Choose a crop inside the image.");
      return;
    }
    void edit(
      { kind: "crop", x: Math.round(cropX), y: Math.round(cropY), width: Math.round(cropW), height: Math.round(cropH) },
      "Cropped the working copy. The original is untouched.",
    );
  }

  function applyConvert() {
    void edit(
      { kind: "encode", format, quality },
      "Converted the working copy. The original is untouched.",
    );
  }

  function rotate(turns: 1 | 2 | 3) {
    void edit(
      { kind: "rotate", turns },
      "Rotated the working copy. The original is untouched.",
    );
  }

  function flip(axis: "x" | "y") {
    void edit(
      { kind: "rotate", turns: 0, flipX: axis === "x", flipY: axis === "y" },
      "Flipped the working copy. The original is untouched.",
    );
  }

  async function strip() {
    if (working || !state) return;
    const base = state;
    working = true;
    try {
      const next = await host.stripMetadata(base);
      if (!next) return;
      push(next);
      host.notify("Stripped metadata from the working copy. The original is untouched.");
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
    future = [state, ...future];
    state = previous;
  }

  function redo() {
    if (!future.length || !state) return;
    const next = future[0];
    future = future.slice(1);
    history = [...history, state];
    state = next;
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
    push(initial);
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

  async function copyImage() {
    if (!host.copyImage || !state) return;
    await host.copyImage(state);
  }

  function imageMenu(event: MouseEvent) {
    if (!host.showMenu) return;
    event.preventDefault();
    event.stopPropagation();
    const items: WorkspaceMenuItem[] = [];
    if (host.copyImage) {
      items.push({ label: "Copy image", icon: "image", action: () => void copyImage() });
    }
    items.push({ label: ACTIONS.saveCopy, icon: "save", action: () => void saveImageCopy() });
    items.push({ separator: true });
    items.push({ label: "Fit", icon: "fit", action: () => (mode = "fit") });
    items.push({ label: "Actual size", icon: "zoom", action: () => (mode = "actual") });
    host.showMenu(event.clientX, event.clientY, items);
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

  $: onHistory({ undo: history.length > 0, redo: future.length > 0, edited: Boolean(state && initial && state !== initial) });

  /** Runs a Tools menu command; TOOL_IDS.image in capabilities.ts lists them. */
  export function runTool(id: string) {
    if (id === "rotate-left") rotate(3);
    else if (id === "rotate-right") rotate(1);
    else if (id === "resize" || id === "crop" || id === "convert") openTool(id);
    else if (id === "flip-horizontal") flip("x");
    else if (id === "flip-vertical") flip("y");
  }

  onMount(async () => {
    try {
      const first = await host.open();
      initial = first;
      state = first;
    } catch (err) {
      error = err instanceof Error ? err.message : "This image could not be read.";
    } finally {
      loading = false;
    }
  });

  onMount(() => {
    if (!canvasEl) return;
    resizeObserver = new ResizeObserver(() => syncCropRect());
    resizeObserver.observe(canvasEl);
    return () => resizeObserver?.disconnect();
  });

  onDestroy(() => {
    resizeObserver?.disconnect();
    host.dispose?.();
  });
</script>

<div class="desk-image">
  <aside class="desk-image-rail" aria-label="Image tools">
    <p class="desk-rail-title">Image</p>
    <dl class="desk-facts">
      <div><dt>Format</dt><dd>{formatLabel}</dd></div>
      <div><dt>Size</dt><dd>{formatBytes(doc.size)}</dd></div>
      <div><dt>Dimensions</dt><dd>{width || "—"} × {height || "—"}</dd></div>
    </dl>
    {#if state?.note}<p class="desk-rail-note">{state.note}</p>{/if}
    <p class="desk-rail-title tools">Tools</p>
    <button type="button" class="desk-rail-tool" class:selected={tool === "resize"} onclick={() => openTool("resize")}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-resize"></use></svg>Resize
    </button>
    <button type="button" class="desk-rail-tool" class:selected={tool === "convert"} onclick={() => openTool("convert")}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-convert"></use></svg>Convert
    </button>
    <button type="button" class="desk-rail-tool" class:selected={tool === "crop"} onclick={() => openTool("crop")}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-crop"></use></svg>Crop
    </button>
    <button type="button" class="desk-rail-tool" onclick={() => rotate(3)} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-rotate"></use></svg>Rotate left
    </button>
    <button type="button" class="desk-rail-tool" onclick={() => rotate(1)} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-rotate"></use></svg>Rotate right
    </button>
    <button type="button" class="desk-rail-tool" onclick={() => flip("x")} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-convert"></use></svg>Flip horizontal
    </button>
    <button type="button" class="desk-rail-tool" onclick={() => flip("y")} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-convert"></use></svg>Flip vertical
    </button>
    {#if ["jpg", "jpeg", "png", "webp"].includes(state?.ext ?? doc.ext)}
      <button type="button" class="desk-rail-tool" onclick={() => void strip()} disabled={working}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-shield"></use></svg>Strip metadata
      </button>
    {/if}
    <div class="desk-rail-gap"></div>
    <button type="button" class="desk-rail-tool" onclick={undo} disabled={!history.length}>Undo</button>
    <button type="button" class="desk-rail-tool" onclick={redo} disabled={!future.length}>Redo</button>
    <button type="button" class="desk-rail-tool" onclick={() => void revertImage()} disabled={state === initial}>{ACTIONS.revert}</button>
  </aside>

  <section class="desk-image-stage">
    <div class="desk-image-bar">
      <span>Rendered from the local file. Nothing is uploaded.</span>
      <span class="desk-seg">
        <button type="button" class:active={mode === "fit"} aria-pressed={mode === "fit"} onclick={() => (mode = "fit")}>Fit</button>
        <button type="button" class:active={mode === "actual"} aria-pressed={mode === "actual"} onclick={() => (mode = "actual")}>Actual</button>
      </span>
    </div>
    {#if tool}
      <div class="desk-image-tool" role="dialog" aria-label={tool === "resize" ? "Resize image" : tool === "crop" ? "Crop image" : "Convert image"}>
        <div class="desk-image-tool-head">
          <b>{tool === "resize" ? "Resize image" : tool === "crop" ? "Crop image" : "Convert image"}</b>
          <button type="button" aria-label="Close" onclick={() => (tool = null)}>×</button>
        </div>
        {#if tool === "resize"}
          <div class="desk-seg desk-image-modes">
            <button type="button" class:active={resizeMode === "pixels"} aria-pressed={resizeMode === "pixels"} onclick={() => (resizeMode = "pixels")}>Pixels</button>
            <button type="button" class:active={resizeMode === "percent"} aria-pressed={resizeMode === "percent"} onclick={() => (resizeMode = "percent")}>Percent</button>
          </div>
          {#if resizeMode === "pixels"}
            <div class="desk-image-field-row">
              <label>Width <input type="number" min="1" max="12000" value={targetWidth} oninput={changeWidth} /></label>
              <label>Height <input type="number" min="1" max="12000" value={targetHeight} oninput={changeHeight} /></label>
            </div>
            <label class="desk-image-check"><input type="checkbox" bind:checked={lockRatio} /> Keep proportions</label>
          {:else}
            <label class="desk-image-field">Scale
              <input type="range" min="1" max="400" bind:value={resizePercent} />
              <span>{resizePercent}%</span>
            </label>
          {/if}
          <p class="desk-image-hint">Original: {width} × {height}</p>
          <button type="button" class="btn-primary desk-image-apply" disabled={working} onclick={applyResize}>{working ? "Working…" : "Resize"}</button>
        {:else if tool === "crop"}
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
          <button type="button" class="btn-primary desk-image-apply" disabled={working} onclick={applyCrop}>{working ? "Working…" : "Crop"}</button>
        {:else}
          <label class="desk-image-field">Format
            <select bind:value={format}>
              {#each FORMATS as item}<option value={item.ext}>{item.label}</option>{/each}
            </select>
          </label>
          {#if ["jpg", "webp", "avif"].includes(format)}
            <label class="desk-image-field">Quality
              <input type="range" min="40" max="100" bind:value={quality} />
              <span>{quality}%</span>
            </label>
          {/if}
          <p class="desk-image-hint">{width} × {height} · original stays untouched</p>
          <button type="button" class="btn-primary desk-image-apply" disabled={working} onclick={applyConvert}>{working ? "Working…" : "Convert"}</button>
        {/if}
      </div>
    {/if}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div bind:this={canvasEl} class="desk-image-canvas" class:actual={mode === "actual"} role="region" aria-label="Image preview" tabindex="0">
      {#if loading}
        <p class="desk-empty">Reading the image…</p>
      {:else if error}
        <p class="desk-empty">{error}</p>
      {:else if state}
        <img bind:this={image} src={state.ref} alt={doc.name} draggable="false" oncontextmenu={imageMenu} />
        {#if tool === "crop" && cropRect.width > 0.5 && cropRect.height > 0.5}
          <span
            class="desk-crop-rect"
            aria-hidden="true"
            style={`left:${cropRect.left}px;top:${cropRect.top}px;width:${cropRect.width}px;height:${cropRect.height}px`}
          ></span>
        {/if}
      {/if}
    </div>
  </section>
</div>

{#if showFooter}
  <footer class="desk-window-footer">
    <span>{width || "—"} × {height || "—"}</span>
    <span>{formatBytes(workingBytes)}</span>
    <span>{formatLabel}</span>
    <span class="desk-footer-right">{mode === "actual" ? "100%" : "Fit"}</span>
  </footer>
{/if}

<style>
  .desk-image {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .desk-image-rail {
    width: 194px;
    flex: none;
    overflow: auto;
    padding: 12px 10px;
    background: var(--bg-surface);
    border-right: 1px solid var(--border-subtle);
  }
  .desk-rail-title {
    margin: 0 0 8px;
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 500;
  }
  .desk-rail-title.tools { margin-top: 12px; }
  .desk-facts {
    display: grid;
    gap: 8px;
    margin: 0 0 16px;
  }
  .desk-facts div {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    font-size: 12px;
  }
  .desk-facts dt { color: var(--text-secondary); }
  .desk-facts dd { margin: 0; color: var(--text-primary); text-align: right; }
  .desk-rail-tool {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    margin: 0 0 1px;
    padding: 4px 8px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-primary);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .desk-rail-tool:hover { background: var(--bg-subtle); }
  .desk-rail-tool .ico { width: 16px; height: 16px; color: var(--text-secondary); }
  .desk-rail-tool:disabled { opacity: 0.45; cursor: default; }
  .desk-image-stage {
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
    font-size: 12px;
  }
  .desk-seg {
    display: flex;
    overflow: hidden;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    background: var(--bg-surface);
  }
  .desk-seg button {
    height: 28px;
    padding: 0 10px;
    border: 0;
    border-right: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-secondary);
    font-size: 12px;
    cursor: pointer;
  }
  .desk-seg button:last-child { border-right: 0; }
  .desk-seg button.active {
    background: var(--bg-subtle);
    color: var(--text-primary);
    font-weight: 500;
  }
  .desk-image-canvas {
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
  .desk-image-rail .desk-rail-tool.selected {
    background: var(--bg-subtle);
    color: var(--text-primary);
    font-weight: 500;
  }
  .desk-rail-note {
    margin: 0 0 10px;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.45;
  }
  .desk-rail-gap {
    height: 1px;
    margin: 6px 0;
    background: var(--border-subtle);
  }
  .desk-image-stage { position: relative; }
  .desk-image-canvas { position: relative; }
  .desk-image-modes { margin-bottom: 10px; }
  .desk-crop-rect {
    position: absolute;
    z-index: 2;
    border: 2px solid #ffffff;
    outline: 1px solid rgb(0 0 0 / 80%);
    box-shadow: 0 0 0 9999px rgb(0 0 0 / 45%);
    pointer-events: none;
  }
  .desk-image-hint.invalid { color: #b42318; }
  :global([data-theme="dark"]) .desk-image-hint.invalid { color: #ffb4ab; }
  .desk-image-tool {
    position: absolute;
    top: 50px;
    right: 14px;
    z-index: 6;
    width: min(310px, calc(100% - 28px));
    padding: 12px;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    background: var(--bg-surface);
    box-shadow: var(--shadow-float);
  }
  .desk-image-tool-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
    font-size: 13px;
  }
  .desk-image-tool-head button {
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: var(--text-secondary);
    font-size: 16px;
    cursor: pointer;
  }
  .desk-image-tool-head button:hover { background: var(--bg-subtle); color: var(--text-primary); }
  .desk-image-field-row { display: flex; gap: 8px; }
  .desk-image-field-row label,
  .desk-image-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 8px;
    font-size: 11px;
    color: var(--text-secondary);
  }
  .desk-image-field-row label { flex: 1; }
  .desk-image-field-row input:focus-visible,
  .desk-image-field select:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -1px;
  }
  .desk-image-field-row input,
  .desk-image-field select {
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
  .desk-image-check { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-secondary); }
  .desk-image-field input[type="range"] { width: 100%; }
  .desk-image-hint { margin: 8px 0 10px; font-size: 11px; color: var(--text-secondary); }
  .desk-image-apply { width: 100%; height: 32px; font-size: 12px; }
  .desk-empty { color: var(--text-secondary); font-size: 13px; }
  @media (max-width: 720px) {
    .desk-image { flex-direction: column; }
    .desk-image-rail {
      width: 100%;
      border-right: 0;
      border-bottom: 1px solid var(--border-subtle);
    }
  }
</style>
