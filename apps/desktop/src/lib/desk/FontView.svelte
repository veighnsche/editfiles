<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import type { Doc } from "./types";
  import { readDocBytes } from "./storage";
  import { downloadOriginal } from "./files";
  import { formatBytes } from "./labels";

  export let doc: Doc;

  let family = "";
  let face: FontFace | null = null;
  let loaded = false;
  let error = "";
  let sample = "Handgloves 0123";
  let sampleSize = 64;

  onMount(async () => {
    try {
      const bytes = await readDocBytes(doc);
      family = `EditFilesFont-${doc.id.replace(/[^a-z0-9]/gi, "")}`;
      face = new FontFace(family, bytes.slice().buffer as ArrayBuffer);
      await face.load();
      document.fonts.add(face);
      loaded = true;
    } catch {
      error = "This font could not be loaded. The file may be damaged or use an unsupported format.";
    }
  });

  onDestroy(() => {
    if (face) document.fonts.delete(face);
  });
</script>

<div class="desk-font">
  <aside class="font-rail">
    <p class="desk-rail-title">Font</p>
    <dl class="desk-facts">
      <div><dt>Format</dt><dd>{doc.ext.toUpperCase()}</dd></div>
      <div><dt>Size</dt><dd>{formatBytes(doc.size)}</dd></div>
    </dl>
    <p class="desk-rail-title tools">Preview</p>
    <label class="font-field">Sample text
      <input bind:value={sample} maxlength="120" />
    </label>
    <label class="font-field">Size
      <input type="range" min="24" max="140" step="2" bind:value={sampleSize} />
      <span>{sampleSize}px</span>
    </label>
    <button type="button" class="desk-rail-tool" onclick={() => void downloadOriginal(doc)}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-export"></use></svg>Save a copy
    </button>
    <p class="rail-note">Rendered locally from the font file. Nothing is uploaded.</p>
  </aside>

  <section class="font-stage">
    {#if error}
      <p class="desk-empty">{error}</p>
    {:else}
      <p
        class="font-sample"
        class:loading={!loaded}
        style:font-family={loaded ? family : "inherit"}
        style:font-size={`${sampleSize}px`}
      >{sample || "Handgloves 0123"}</p>
      <p class="font-status" role="status">{loaded ? "Rendered locally from the font file." : "Loading the font…"}</p>
    {/if}
  </section>
</div>

<footer class="desk-window-footer">
  <span>{doc.ext.toUpperCase()}</span>
  <span>{formatBytes(doc.size)}</span>
  <span>Local only</span>
  <span class="desk-footer-right">{loaded ? "Preview ready" : "Loading"}</span>
</footer>

<style>
  .desk-font { flex: 1; min-height: 0; display: flex; }
  .font-rail {
    width: 220px;
    flex: none;
    overflow: auto;
    padding: 12px 10px;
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
  .font-stage {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    padding: 32px;
    overflow: auto;
    text-align: center;
    background: var(--bg-canvas);
  }
  .font-sample {
    margin: 0;
    max-width: 100%;
    color: var(--text-primary);
    line-height: 1.2;
    overflow-wrap: anywhere;
  }
  .font-sample.loading { opacity: 0.45; }
  .font-status { margin: 0; color: var(--text-secondary); font-size: 12px; }
  .rail-note { margin-top: 16px; color: var(--text-secondary); font-size: 11px; line-height: 1.5; }
  @media (max-width: 720px) {
    .font-rail { width: 170px; }
  }
</style>
