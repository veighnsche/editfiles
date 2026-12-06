<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import type { Doc } from "./types";
  import { readDocUrl } from "./storage";
  import { addGeneratedDoc, deskMetrics, openDoc, updateDocMeta } from "./state";
  import { showToast } from "./ui";
  import { openMenu } from "./menu";
  import { formatBytes } from "./labels";

  export let doc: Doc;

  let url = "";
  let loading = true;
  let error = "";
  let mode: "fit" | "actual" = "fit";
  let width = doc.width ?? 0;
  let height = doc.height ?? 0;
  let image: HTMLImageElement | undefined;
  let tool: "resize" | "convert" | "crop" | null = null;
  let targetWidth = 0;
  let targetHeight = 0;
  let lockRatio = true;
  let format = "image/png";
  let quality = 0.85;
  let cropX = 0;
  let cropY = 0;
  let cropW = 0;
  let cropH = 0;
  let working = false;
  let canvasEl: HTMLDivElement | undefined;
  let cropRect = { left: 0, top: 0, width: 0, height: 0 };
  let resizeObserver: ResizeObserver | undefined;
  let cropKey = "";

  $: cropOutside =
    cropX < 0 || cropY < 0 || cropW < 1 || cropH < 1 || cropX + cropW > width || cropY + cropH > height;

  $: cropKey = `${tool}|${mode}|${width}|${height}|${cropX}|${cropY}|${cropW}|${cropH}|${image ? 1 : 0}`;
  $: if (cropKey) tick().then(syncCropRect);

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
    const scaleX = renderedW / naturalW;
    const scaleY = renderedH / naturalH;
    cropRect = {
      left: image.offsetLeft + x * scaleX,
      top: image.offsetTop + y * scaleY,
      width: w * scaleX,
      height: h * scaleY,
    };
  }

  function loaded() {
    if (!image) return;
    width = image.naturalWidth;
    height = image.naturalHeight;
    updateDocMeta(doc.id, { width, height });
  }

  async function copyImage() {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || "image/png"]: blob })]);
      showToast("Image copied.");
    } catch {
      showToast("The image could not be copied. Use Save a copy instead.");
    }
  }

  const FORMATS = [
    { mime: "image/png", label: "PNG", ext: "png" },
    { mime: "image/jpeg", label: "JPEG", ext: "jpg" },
    { mime: "image/webp", label: "WebP", ext: "webp" },
  ];

  function originalFormat(): { mime: string; ext: string } {
    if (doc.ext === "jpg" || doc.ext === "jpeg") return { mime: "image/jpeg", ext: "jpg" };
    if (doc.ext === "webp") return { mime: "image/webp", ext: "webp" };
    return { mime: "image/png", ext: "png" };
  }

  function openTool(next: "resize" | "convert" | "crop") {
    tool = next;
    targetWidth = width || image?.naturalWidth || 1;
    targetHeight = height || image?.naturalHeight || 1;
    cropX = 0;
    cropY = 0;
    cropW = image?.naturalWidth || width || 1;
    cropH = image?.naturalHeight || height || 1;
    format = originalFormat().mime;
    quality = 0.85;
  }

  function changeWidth(event: Event) {
    targetWidth = Math.max(1, Math.min(12000, Math.round(Number((event.currentTarget as HTMLInputElement).value) || 1)));
    if (lockRatio && width && height) targetHeight = Math.max(1, Math.round(targetWidth * (height / width)));
  }

  function changeHeight(event: Event) {
    targetHeight = Math.max(1, Math.min(12000, Math.round(Number((event.currentTarget as HTMLInputElement).value) || 1)));
    if (lockRatio && width && height) targetWidth = Math.max(1, Math.round(targetHeight * (width / height)));
  }

  function canvasBlob(canvas: HTMLCanvasElement, mime: string, level: number): Promise<Blob | null> {
    return new Promise((resolve) => canvas.toBlob(resolve, mime, mime === "image/png" ? undefined : level));
  }

  async function renderCopy(widthValue: number, heightValue: number, mime: string, level: number): Promise<Blob> {
    if (!image || !image.complete) throw new Error("The image is still loading.");
    if (widthValue < 1 || heightValue < 1 || widthValue > 12000 || heightValue > 12000 || widthValue * heightValue > 40_000_000) {
      throw new Error("Choose a size below 12,000 pixels per side and 40 megapixels.");
    }
    const canvas = document.createElement("canvas");
    canvas.width = widthValue;
    canvas.height = heightValue;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not prepare the image.");
    if (mime === "image/jpeg") {
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, widthValue, heightValue);
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, widthValue, heightValue);
    const blob = await canvasBlob(canvas, mime, level);
    if (!blob) throw new Error("This browser could not save the image.");
    return blob;
  }

  async function transformImage(kind: "left" | "right" | "flipX" | "flipY") {
    if (working || !image) return;
    working = true;
    try {
      const source = originalFormat();
      const naturalWidth = image.naturalWidth;
      const naturalHeight = image.naturalHeight;
      const rotate = kind === "left" || kind === "right";
      const canvas = document.createElement("canvas");
      canvas.width = rotate ? naturalHeight : naturalWidth;
      canvas.height = rotate ? naturalWidth : naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser could not prepare the image.");
      if (source.mime === "image/jpeg") {
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.translate(canvas.width / 2, canvas.height / 2);
      if (kind === "left") context.rotate(-Math.PI / 2);
      if (kind === "right") context.rotate(Math.PI / 2);
      if (kind === "flipX") context.scale(-1, 1);
      if (kind === "flipY") context.scale(1, -1);
      context.drawImage(image, -naturalWidth / 2, -naturalHeight / 2);
      const blob = await canvasBlob(canvas, source.mime, 0.9);
      if (!blob) throw new Error("This browser could not save the image.");
      const base = doc.name.replace(/\.[^.]+$/, "");
      const suffix = kind === "left" ? "rotated-left" : kind === "right" ? "rotated-right" : kind === "flipX" ? "flipped-horizontal" : "flipped-vertical";
      const next = await addGeneratedDoc(`${base}-${suffix}.${source.ext}`, blob, "image", source.ext);
      const { w, h } = get(deskMetrics);
      openDoc(next.id, w, h);
      showToast(`Saved ${next.name}. The original is unchanged.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "The image could not be transformed.");
    } finally {
      working = false;
    }
  }

  function transformMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    openMenu(event.clientX, event.clientY, [
      { label: "Rotate left 90°", icon: "rotate", action: () => void transformImage("left") },
      { label: "Rotate right 90°", icon: "rotate", action: () => void transformImage("right") },
      { separator: true },
      { label: "Flip horizontal", icon: "convert", action: () => void transformImage("flipX") },
      { label: "Flip vertical", icon: "convert", action: () => void transformImage("flipY") },
    ]);
  }

  async function applyCrop() {
    if (working || !image) return;
    const x = Math.round(cropX);
    const y = Math.round(cropY);
    const w = Math.round(cropW);
    const h = Math.round(cropH);
    const naturalWidth = image.naturalWidth;
    const naturalHeight = image.naturalHeight;
    if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w < 1 || h < 1 || x + w > naturalWidth || y + h > naturalHeight) {
      showToast("Choose a crop inside the image.");
      return;
    }
    if (w > 12000 || h > 12000 || w * h > 40_000_000) {
      showToast("Choose a crop below 12,000 pixels per side and 40 megapixels.");
      return;
    }
    working = true;
    try {
      const source = originalFormat();
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser could not prepare the image.");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, x, y, w, h, 0, 0, w, h);
      const blob = await canvasBlob(canvas, source.mime, 0.9);
      if (!blob) throw new Error("This browser could not save the image.");
      const base = doc.name.replace(/\.[^.]+$/, "");
      const next = await addGeneratedDoc(`${base}-cropped.${source.ext}`, blob, "image", source.ext);
      const { w: deskW, h: deskH } = get(deskMetrics);
      openDoc(next.id, deskW, deskH);
      tool = null;
      showToast(`Saved ${next.name}. The original is unchanged.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "The image could not be cropped.");
    } finally {
      working = false;
    }
  }

  async function applyResize() {
    if (working) return;
    working = true;
    try {
      const source = originalFormat();
      const copy = await renderCopy(targetWidth, targetHeight, source.mime, 0.9);
      const base = doc.name.replace(/\.[^.]+$/, "");
      const next = await addGeneratedDoc(`${base}-${targetWidth}x${targetHeight}.${source.ext}`, copy, "image", source.ext);
      const { w, h } = get(deskMetrics);
      openDoc(next.id, w, h);
      tool = null;
      showToast(`Saved ${next.name}. The original is unchanged.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "The image could not be resized.");
    } finally {
      working = false;
    }
  }

  async function applyConvert() {
    if (working) return;
    working = true;
    try {
      const chosen = FORMATS.find((item) => item.mime === format) ?? FORMATS[0];
      const copy = await renderCopy(width || image?.naturalWidth || 1, height || image?.naturalHeight || 1, chosen.mime, quality);
      const base = doc.name.replace(/\.[^.]+$/, "");
      const next = await addGeneratedDoc(`${base}-converted.${chosen.ext}`, copy, "image", chosen.ext);
      const { w, h } = get(deskMetrics);
      openDoc(next.id, w, h);
      tool = null;
      showToast(`Saved ${next.name}. The original is unchanged.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "The image could not be converted.");
    } finally {
      working = false;
    }
  }

  function imageMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    openMenu(event.clientX, event.clientY, [
      { label: "Copy image", icon: "image", action: () => void copyImage() },
      { label: "Save a copy", icon: "save", action: download },
      { separator: true },
      { label: "Fit", icon: "fit", action: () => (mode = "fit") },
      { label: "Actual size", icon: "zoom", action: () => (mode = "actual") },
    ]);
  }

  function download() {
    if (!url) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = doc.name;
    link.click();
    showToast("Saved a copy. The original stays untouched.");
  }

  onMount(async () => {
    try {
      url = await readDocUrl(doc);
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

  onMount(() => {
    const onView = (event: Event) => {
      const detail = (event as CustomEvent<{ winId: string; action: string }>).detail;
      if (!detail) return;
      if (detail.action === "fit") mode = "fit";
      else if (detail.action === "actual") mode = "actual";
    };
    window.addEventListener("desk:view", onView);
    return () => window.removeEventListener("desk:view", onView);
  });

  onDestroy(() => {
    if (doc.source === "imported" && url) URL.revokeObjectURL(url);
  });
</script>

<div class="desk-image">
  <aside class="desk-image-rail">
    <p class="desk-rail-title">Image</p>
    <dl class="desk-facts">
      <div><dt>Format</dt><dd>{doc.ext.toUpperCase()}</dd></div>
      <div><dt>Size</dt><dd>{formatBytes(doc.size)}</dd></div>
      <div><dt>Dimensions</dt><dd>{width} × {height}</dd></div>
    </dl>
    <p class="desk-rail-title tools">Tools</p>
    <button type="button" class="desk-rail-tool" onclick={download}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-export"></use></svg>Export a copy
    </button>
    <button type="button" class="desk-rail-tool" class:selected={tool === "resize"} onclick={() => openTool("resize")}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-resize"></use></svg>Resize
    </button>
    <button type="button" class="desk-rail-tool" class:selected={tool === "convert"} onclick={() => openTool("convert")}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-convert"></use></svg>Convert
    </button>
    <button type="button" class="desk-rail-tool" class:selected={tool === "crop"} onclick={() => openTool("crop")}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-crop"></use></svg>Crop
    </button>
    <button type="button" class="desk-rail-tool" onclick={transformMenu}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-rotate"></use></svg>Rotate / flip
    </button>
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
      <div class="desk-image-tool" role="dialog" aria-label={tool === "resize" ? "Resize image" : "Convert image"}>
        <div class="desk-image-tool-head">
          <b>{tool === "resize" ? "Resize image" : tool === "crop" ? "Crop image" : "Convert image"}</b>
          <button type="button" aria-label="Close" onclick={() => (tool = null)}>×</button>
        </div>
        {#if tool === "resize"}
          <div class="desk-image-field-row">
            <label>Width <input type="number" min="1" max="12000" value={targetWidth} oninput={changeWidth} /></label>
            <label>Height <input type="number" min="1" max="12000" value={targetHeight} oninput={changeHeight} /></label>
          </div>
          <label class="desk-image-check"><input type="checkbox" bind:checked={lockRatio} /> Keep proportions</label>
          <p class="desk-image-hint">Original: {width} × {height}</p>
          <button type="button" class="btn-primary desk-image-apply" disabled={working} onclick={applyResize}>{working ? "Saving…" : "Save a resized copy"}</button>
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
          <button type="button" class="btn-primary desk-image-apply" disabled={working} onclick={applyCrop}>{working ? "Saving…" : "Save a cropped copy"}</button>
        {:else}
          <label class="desk-image-field">Format
            <select bind:value={format}>
              {#each FORMATS as item}<option value={item.mime}>{item.label}</option>{/each}
            </select>
          </label>
          {#if format !== "image/png"}
            <label class="desk-image-field">Quality
              <input type="range" min="0.5" max="0.95" step="0.05" bind:value={quality} />
              <span>{Math.round(quality * 100)}%</span>
            </label>
          {/if}
          <p class="desk-image-hint">{width} × {height} · original stays untouched</p>
          <button type="button" class="btn-primary desk-image-apply" disabled={working} onclick={applyConvert}>{working ? "Saving…" : "Save a converted copy"}</button>
        {/if}
      </div>
    {/if}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div bind:this={canvasEl} class="desk-image-canvas" class:actual={mode === "actual"} role="region" aria-label="Image preview" tabindex="0">
      {#if loading}
        <p class="desk-empty">Reading the image…</p>
      {:else if error}
        <p class="desk-empty">{error}</p>
      {:else}
        <img bind:this={image} src={url} alt={doc.name} onload={loaded} draggable="false" oncontextmenu={imageMenu} />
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

<footer class="desk-window-footer">
  <span>{width || "—"} × {height || "—"}</span>
  <span>{formatBytes(doc.size)}</span>
  <span>{doc.ext.toUpperCase()}</span>
  <span class="desk-footer-right">{mode === "actual" ? "100%" : "Fit"}</span>
</footer>


<style>
  .desk-image-rail .desk-rail-tool.selected {
    background: var(--bg-subtle);
    color: var(--text-primary);
    font-weight: 500;
  }
  .desk-image-stage { position: relative; }
  .desk-image-canvas { position: relative; }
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
</style>
