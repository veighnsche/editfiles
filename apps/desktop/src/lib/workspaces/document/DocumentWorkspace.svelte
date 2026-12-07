<script lang="ts">
  import { onMount } from "svelte";
  import type { DocumentDoc, DocumentHost } from "../contracts";

  export let doc: DocumentDoc;
  export let host: DocumentHost;
  export let showFooter = true;

  let text = "";
  let loading = true;
  let error = "";

  onMount(async () => {
    try {
      text = await host.readText();
    } catch (err) {
      error = err instanceof Error ? err.message : "This document could not be read.";
    } finally {
      loading = false;
    }
  });

  async function copyText() {
    try {
      await navigator.clipboard.writeText(text);
      host.notify(`Copied all the text of ${doc.name}.`);
    } catch {
      host.notify("The text could not be copied. Select it and use Copy from the Edit menu.");
    }
  }

  async function run(action: () => Promise<void>, failure: string) {
    try {
      await action();
    } catch (err) {
      host.notify(typeof err === "string" ? err : err instanceof Error ? err.message : failure);
    }
  }

  /** Export… (⇧⌘E): the text as a plain-text file. */
  export async function exportText() {
    if (!text) return;
    await run(() => host.exportText(text), "The text could not be exported.");
  }
</script>

<div class="desk-document">
  <div class="desk-workspace-tools">
    <span class="preview-label" title="EditFiles shows this document's text. It can't edit this format.">Read-only preview</span>
    <span class="desk-footer-right">
      {#if host.openExternally}
        <button type="button" class="btn-outline" onclick={() => void run(() => host.openExternally!(), "The file could not be opened.")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-open"></use></svg>Open in Default App
        </button>
      {/if}
      {#if host.reveal}
        <button type="button" class="btn-outline" onclick={() => void run(() => host.reveal!(), "The file could not be shown.")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg>{host.revealLabel ?? "Show in Finder"}
        </button>
      {/if}
      <button type="button" class="btn-outline" onclick={copyText} disabled={!text}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-copy"></use></svg>Copy All Text
      </button>
      <button type="button" class="btn-outline" onclick={() => void exportText()} disabled={!text}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-export"></use></svg>Export as Text…
      </button>
      {#if host.download}
        <button type="button" class="btn-outline" onclick={() => void run(() => host.download!(), "The file could not be downloaded.")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-download"></use></svg>Download
        </button>
      {/if}
    </span>
  </div>
  {#if loading}
    <p class="desk-empty">Reading the document…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <pre class="desk-document-text" role="region" aria-label="Document text" tabindex="0">{text}</pre>
  {/if}
</div>

{#if showFooter}
  <footer class="desk-window-footer">
    <span>{text ? text.split(/\r\n|\r|\n/).length : 0} lines</span>
    <span>{text.length} characters</span>
    <span>{doc.ext.toUpperCase()}</span>
    <span class="desk-footer-right">Read-only</span>
  </footer>
{/if}

<style>
  .desk-document {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 12px 16px 0;
    background: var(--bg-canvas);
  }
  .desk-workspace-tools {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: none;
    margin-bottom: 8px;
    color: var(--text-secondary);
    font-size: 12px;
  }
  .desk-workspace-tools { flex-wrap: wrap; }
  .desk-footer-right { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; }
  .desk-footer-right .btn-outline { height: 30px; font-size: 12px; }
  .preview-label {
    padding: 2px 8px;
    border: 1px solid var(--border-subtle);
    border-radius: 999px;
    font-weight: 600;
  }
  .desk-document-text {
    flex: 1;
    min-height: 0;
    margin: 0 0 14px;
    overflow: auto;
    padding: 18px 20px;
    border: 1px solid var(--control-border);
    border-radius: 8px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: 400 14px/1.65 var(--font-doc);
    white-space: pre-wrap;
    overflow-wrap: break-word;
  }
  .desk-document-text:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .desk-empty { color: var(--text-secondary); font-size: 13px; }
</style>
