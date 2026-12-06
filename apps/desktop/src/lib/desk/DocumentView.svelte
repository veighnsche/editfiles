<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import { readDocBytes } from "./storage";
  import { readDocumentText } from "./officeCore";
  import { downloadOriginal } from "./files";
  import { showToast } from "./ui";

  export let doc: Doc;

  let text = "";
  let loading = true;
  let error = "";

  onMount(async () => {
    try {
      const bytes = await readDocBytes(doc);
      text = await readDocumentText(bytes, doc.ext);
    } catch (err) {
      error = err instanceof Error ? err.message : "This document could not be read.";
    } finally {
      loading = false;
    }
  });

  async function copyText() {
    try {
      await navigator.clipboard.writeText(text);
      showToast("Document text copied.");
    } catch {
      showToast("The text could not be copied. Select it and use your browser's copy command.");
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
      <button type="button" class="btn-outline" onclick={() => void downloadOriginal(doc)}>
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

<footer class="desk-window-footer">
  <span>{text ? text.split(/\r\n|\r|\n/).length : 0} lines</span>
  <span>{text.length} characters</span>
  <span>{doc.ext.toUpperCase()}</span>
  <span class="desk-footer-right">Read-only</span>
</footer>
