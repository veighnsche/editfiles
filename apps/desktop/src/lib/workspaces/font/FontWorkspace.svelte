<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import type { FontDoc, FontHost, WorkspaceMenuItem } from "../contracts";
  import { readFontInfo, type FontInfo } from "./fontInfo";

  export let doc: FontDoc;
  export let host: FontHost;
  export let showFooter = true;

  let sampleInput: HTMLInputElement | undefined;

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

  $: hasFacts = !!(info?.family || info?.style || info?.version || info?.glyphs);
  $: sizeProgress = `${Math.round(((sampleSize - 24) / (140 - 24)) * 100)}%`;

  function setSampleSize(next: number) {
    sampleSize = Math.min(140, Math.max(24, next));
  }

  async function copyGlyph(glyph: string) {
    try {
      await navigator.clipboard.writeText(glyph);
      host.notify(`Copied “${glyph}”.`);
    } catch {
      host.notify("The clipboard is not available.");
    }
  }

  /** The specimen's own menu (docs/VISUAL_AUDIT.md 2.11). */
  function stageMenu(event: MouseEvent) {
    const show = host.showMenu;
    if (!show) return;
    event.preventDefault();
    event.stopPropagation();
    const cell = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-glyph]") : null;
    const glyph = cell?.dataset.glyph;
    const items: WorkspaceMenuItem[] = [];
    if (glyph) items.push({ label: `Copy “${glyph}”`, icon: "copy", action: () => void copyGlyph(glyph) }, { separator: true });
    if (host.install) items.push({ label: installed ? "Installed" : "Install Font", icon: "install", disabled: installing || !loaded || !!installed, action: () => void install() });
    if (host.reveal) items.push({ label: host.revealLabel ?? "Show in Finder", icon: "folder", action: () => void run(() => host.reveal!(), "The font file could not be shown.") });
    if (host.download) items.push({ label: "Download", icon: "download", action: () => void run(() => host.download!(), "The font could not be downloaded.") });
    if (items.length && !items.at(-1)?.separator) items.push({ separator: true });
    items.push(
      { label: "Edit Sample Text", action: () => { sampleInput?.focus(); sampleInput?.select(); } },
      { label: "Larger Text", disabled: sampleSize >= 140, action: () => setSampleSize(sampleSize + 8) },
      { label: "Smaller Text", disabled: sampleSize <= 24, action: () => setSampleSize(sampleSize - 8) },
    );
    show(event.clientX, event.clientY, items);
  }

  onDestroy(() => {
    if (face) document.fonts.delete(face);
    if (fontUrl) host.releaseUrl?.(fontUrl);
  });
</script>

<div class="desk-font">
  <aside class="font-rail side-rail ws-rail" data-narrow="stack" aria-label="Font">
    <!-- No empty "Font" heading when the file has no readable names (WOFF2) and nothing to install (web). -->
    {#if hasFacts || host.install}<p class="side-rail-heading">Font</p>{/if}
    {#if hasFacts}
      <dl class="desk-facts">
        {#if info?.family}<div><dt>Family</dt><dd>{info.family}</dd></div>{/if}
        {#if info?.style}<div><dt>Style</dt><dd>{info.style}</dd></div>{/if}
        {#if info?.version}<div><dt>Version</dt><dd>{info.version}</dd></div>{/if}
        {#if info?.glyphs}<div><dt>Glyphs</dt><dd>{info.glyphs.toLocaleString()}</dd></div>{/if}
      </dl>
    {/if}
    {#if host.install}
      <div class="font-actions">
        <button type="button" class="btn-tool primary" onclick={() => void install()} disabled={installing || !loaded || !!installed}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-install"></use></svg>
          {installed ? "Installed" : installing ? "Installing…" : "Install Font"}
        </button>
      </div>
    {/if}
    <p class="side-rail-heading">Preview</p>
    <div class="font-fields">
      <label class="font-field">Sample text
        <input bind:this={sampleInput} bind:value={sample} maxlength="120" />
      </label>
      <label class="font-field">
        <span class="font-field-head">Text size<span>{sampleSize}px</span></span>
        <input type="range" min="24" max="140" step="2" bind:value={sampleSize} style:--range-progress={sizeProgress} />
      </label>
    </div>
    {#if installed}<p class="rail-note">{installed}</p>{/if}
  </aside>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <section class="font-stage" tabindex="0" aria-label="Font preview" oncontextmenu={stageMenu}>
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
          {#each GLYPHS as glyph}<span data-glyph={glyph}>{glyph}</span>{/each}
        </div>
      {:else}
        <p class="font-status" role="status">Loading the font…</p>
      {/if}
    {/if}
  </section>
</div>

{#if showFooter}
<footer class="statusbar desk-font-footer">
  <span class="statusbar-cell ws-foot-opt">{info?.format ?? doc.ext.toUpperCase()}</span>
  <span class="statusbar-cell">{formatBytes(doc.size)}</span>
  <span class="statusbar-cell ws-foot-opt">Local only</span>
  <span class="statusbar-end"><span class="statusbar-cell" role="status">{error ? "Not loaded" : loaded ? "Preview ready" : "Loading"}</span></span>
</footer>
{/if}

<style>
  .desk-font { flex: 1; min-height: 0; display: flex; }
  .font-fields { padding: 0 8px; }
  .font-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 12px; color: var(--text-secondary); font-size: var(--text-2xs); }
  .font-field input:not([type="range"]) {
    height: var(--control-sm);
    padding: 0 8px;
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-xs);
  }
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
  .font-status { margin: 0; color: var(--text-secondary); font-size: var(--text-xs); }
  .font-actions { display: flex; flex-direction: column; gap: 8px; margin: 0 0 4px; }
  .font-actions .btn-tool { width: 100%; }
  /* 2.15: no cell lines, a hover wash only */
  .glyph-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
    gap: 2px;
    width: 100%;
    max-width: 720px;
  }
  .glyph-grid span {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 48px;
    border-radius: var(--radius-control);
    color: var(--text-primary);
    font-size: 24px;
  }
  .glyph-grid span:hover { background: var(--bg-hover); }
  .rail-note { margin: 16px 8px 0; color: var(--text-secondary); font-size: var(--text-2xs); line-height: 1.5; }
  .desk-facts { display: grid; gap: 8px; margin: 4px 0 16px; padding: 0 8px; }
  .desk-facts:empty { display: none; }
  .desk-facts > div { display: flex; justify-content: space-between; gap: 8px; min-width: 0; font-size: var(--text-xs); }
  .desk-facts dt { flex: none; color: var(--text-secondary); }
  .desk-facts dd { min-width: 0; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .desk-empty { color: var(--text-secondary); font-size: var(--text-sm); }
  .desk-font-footer { padding-right: 24px; }

  /* 2.3 narrow: the rail stacks above the specimen and the window scrolls as one column */
  @container workspace (max-width: 600px) {
    .desk-font { flex-direction: column; overflow: auto; }
    .font-stage { flex: none; overflow: visible; padding: 16px; }
    .desk-facts { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
    .font-actions { flex-direction: row; }
    .font-actions .btn-tool { width: auto; }
    .font-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  }
</style>
