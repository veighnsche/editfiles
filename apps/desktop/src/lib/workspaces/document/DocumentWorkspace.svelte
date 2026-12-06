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
      host.notify("Document text copied.");
    } catch {
      host.notify("The text could not be copied. Select it and use your browser's copy command.");
    }
  }
</script>

<div class="desk-document">
  <div class="desk-workspace-tools">
    <span>Read-only text preview</span>
    <span class="desk-footer-right">
      <button type="button" class="btn-outline" onclick={copyText} disabled={!text}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-copy"></use></svg>Copy text
      </button>
      <button type="button" class="btn-outline" onclick={() => void host.saveCopy()}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-save"></use></svg>Save a copy
      </button>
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
  .desk-footer-right { display: flex; gap: 6px; margin-left: auto; }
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
