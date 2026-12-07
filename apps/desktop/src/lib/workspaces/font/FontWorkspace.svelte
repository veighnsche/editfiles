<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import type { FontDoc, FontHost } from "../contracts";
  import { readFontInfo, type FontInfo } from "./fontInfo";

  export let doc: FontDoc;
  export let host: FontHost;
  export let showFooter = true;

  let family = "";
  let fontUrl = "";
  let face: FontFace | null = null;
  let loaded = false;
  let error = "";
  let sample = "Handgloves 0123";
  let sampleSize = 64;
  let info: FontInfo | null = null;
  let installing = false;
  let installed = "";
  const GLYPHS = [
    ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    ..."abcdefghijklmnopqrstuvwxyz",
    ..."0123456789",
    ..."&@#%?!$€£.,:;'\"()[]{}/-+=*",
  ];

  function formatBytes(value: number | string): string {
    if (typeof value === "string") return value;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  }

  onMount(async () => {
    try {
      fontUrl = await host.fontUrl();
      family = `EditFilesFont-${doc.id.replace(/[^a-z0-9]/gi, "")}`;
      face = new FontFace(family, `url("${fontUrl}")`);
      await face.load();
      document.fonts.add(face);
      loaded = true;
      try {
        const response = await fetch(fontUrl);
        info = await readFontInfo(new Uint8Array(await response.arrayBuffer()), doc.ext);
      } catch {
        info = { format: doc.ext.toUpperCase() };
      }
    } catch {
      error = "This font could not be loaded. The file may be damaged or use an unsupported format.";
    }
  });

  async function run(action: () => Promise<unknown>, failure: string) {
    try {
      await action();
    } catch (err) {
      host.notify(typeof err === "string" ? err : err instanceof Error ? err.message : failure);
    }
  }

  async function install() {
    if (!host.install || installing) return;
    installing = true;
    try {
      const message = await host.install();
      if (message) installed = message;
    } catch (err) {
      host.notify(typeof err === "string" ? err : err instanceof Error ? err.message : "The font could not be installed.");
    } finally {
      installing = false;
    }
  }

  onDestroy(() => {
    if (face) document.fonts.delete(face);
    if (fontUrl) host.releaseUrl?.(fontUrl);
  });
</script>

<div class="desk-font">
  <aside class="font-rail">
    <p class="desk-rail-title">Font</p>
    <dl class="desk-facts">
      {#if info?.family}<div><dt>Family</dt><dd>{info.family}</dd></div>{/if}
      {#if info?.style}<div><dt>Style</dt><dd>{info.style}</dd></div>{/if}
      {#if info?.version}<div><dt>Version</dt><dd>{info.version}</dd></div>{/if}
      {#if info?.glyphs}<div><dt>Glyphs</dt><dd>{info.glyphs.toLocaleString()}</dd></div>{/if}
      <div><dt>Format</dt><dd>{info?.format ?? doc.ext.toUpperCase()}</dd></div>
      <div><dt>File size</dt><dd>{formatBytes(doc.size)}</dd></div>
    </dl>
    <div class="font-actions">
      {#if host.install}
        <button type="button" class="btn-primary" onclick={() => void install()} disabled={installing || !loaded || !!installed}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-install"></use></svg>
          {installed ? "Installed" : installing ? "Installing…" : "Install Font"}
        </button>
      {/if}
      {#if host.reveal}
        <button type="button" class="btn-outline" onclick={() => void run(() => host.reveal!(), "The font file could not be shown.")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg>{host.revealLabel ?? "Show in Finder"}
        </button>
      {/if}
      {#if host.download}
        <button type="button" class="btn-outline" onclick={() => void run(() => host.download!(), "The font could not be downloaded.")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-download"></use></svg>Download
        </button>
      {/if}
    </div>
    <p class="desk-rail-title tools">Preview</p>
    <label class="font-field">Sample text
      <input bind:value={sample} maxlength="120" />
    </label>
    <label class="font-field">
      <span class="font-field-head">Text size<span>{sampleSize}px</span></span>
      <input type="range" min="24" max="140" step="2" bind:value={sampleSize} />
    </label>
    {#if installed}<p class="rail-note">{installed}</p>{/if}
  </aside>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <section class="font-stage" tabindex="0" aria-label="Font preview">
    {#if error}
      <p class="desk-empty">{error}</p>
    {:else}
      <p
        class="font-sample"
        class:loading={!loaded}
        style:font-family={loaded ? family : "inherit"}
        style:font-size={`min(${sampleSize}px, 14cqi)`}
      >{sample || "Handgloves 0123"}</p>
      {#if info?.fullName}<p class="font-status">{info.fullName}</p>{/if}
      {#if loaded}
        <div class="glyph-grid" style:font-family={family} aria-label="Glyphs">
          {#each GLYPHS as glyph}<span>{glyph}</span>{/each}
        </div>
      {:else}
        <p class="font-status" role="status">Loading the font…</p>
      {/if}
    {/if}
  </section>
</div>

{#if showFooter}
<footer class="desk-window-footer">
  <span>{doc.ext.toUpperCase()}</span>
  <span>{formatBytes(doc.size)}</span>
  <span>Local only</span>
  <span class="desk-footer-right">{loaded ? "Preview ready" : "Loading"}</span>
</footer>
{/if}

<style>
  .desk-font { flex: 1; min-height: 0; display: flex; }
  .font-rail {
    width: 220px;
    flex: none;
    overflow: auto;
    padding: 12px;
    border-right: 1px solid var(--border-subtle);
    background: var(--bg-surface);
  }
  .font-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; color: var(--text-secondary); font-size: 11px; }
  .font-field input:not([type="range"]) {
    height: 30px;
    padding: 0 7px;
    border: 1px solid var(--control-border);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
  }
  .font-field input[type="range"] { width: 100%; }
  .font-field-head { display: flex; justify-content: space-between; }
  .font-field-head span { color: var(--text-primary); font-variant-numeric: tabular-nums; }
  .font-stage {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    gap: 16px;
    padding: 32px;
    overflow: auto;
    text-align: center;
    background: var(--bg-canvas);
    container-type: inline-size;
  }
  .font-stage:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .font-sample {
    margin: 0;
    max-width: 100%;
    color: var(--text-primary);
    line-height: 1.2;
    overflow-wrap: break-word;
    text-wrap: balance;
  }
  .font-sample.loading { opacity: 0.45; }
  .font-status { margin: 0; color: var(--text-secondary); font-size: 12px; }
  .font-actions { display: flex; flex-direction: column; gap: 6px; margin-bottom: 6px; }
  .font-actions button { height: 30px; font-size: 12px; justify-content: center; }
  .glyph-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
    gap: 1px;
    width: 100%;
    max-width: 720px;
    border: 1px solid var(--border-subtle);
    background: var(--border-subtle);
  }
  .glyph-grid span {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 48px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font-size: 24px;
  }
  .rail-note { margin-top: 16px; color: var(--text-secondary); font-size: 11px; line-height: 1.5; }
  .desk-rail-title { margin: 0 0 8px; color: var(--text-secondary); font-size: 12px; font-weight: 500; }
  .desk-rail-title.tools { margin-top: 16px; }
  .desk-facts { display: grid; gap: 8px; margin: 0 0 14px; }
  .desk-facts > div { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; }
  .desk-facts dt { color: var(--text-secondary); }
  .desk-facts dd { margin: 0; }
  .desk-empty { color: var(--text-secondary); font-size: 13px; }
  .desk-footer-right { margin-left: auto; }
  @media (max-width: 720px) {
    .font-rail { width: 170px; }
  }
</style>
