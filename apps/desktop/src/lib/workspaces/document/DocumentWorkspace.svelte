<script lang="ts">
  import { onMount } from "svelte";
  import type { DocumentDoc, DocumentHost, WorkspaceMenuItem } from "../contracts";

  export let doc: DocumentDoc;
  export let host: DocumentHost;
  export let showFooter = true;

  /** Hosts that can show a context menu (the desk and native shells add this; see contracts.ts). */
  type MenuHost = DocumentHost & { showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void };

  let text = "";
  let loading = true;
  let error = "";

  // One paragraph per line of text, so DOCX and RTF space their paragraphs the same way.
  $: paragraphs = text
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.trim() !== "");
  $: lineCount = text ? text.split(/\r\n|\r|\n/).length : 0;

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

  async function copySelection(selected: string) {
    try {
      await navigator.clipboard.writeText(selected);
      host.notify("Copied.");
    } catch {
      host.notify("The clipboard is not available.");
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

  /** The canvas menu (docs/VISUAL_AUDIT.md 2.11): copy, then the file's own actions. */
  function canvasMenu(event: MouseEvent) {
    const menuHost = host as MenuHost;
    if (!menuHost.showMenu) return;
    event.preventDefault();
    const selected = window.getSelection()?.toString() ?? "";
    const items: WorkspaceMenuItem[] = [
      selected
        ? { label: "Copy", icon: "copy", shortcut: "⌘C", action: () => void copySelection(selected) }
        : { label: "Copy All Text", icon: "copy", disabled: !text, action: () => void copyText() },
      { separator: true },
      { label: "Export as Text…", icon: "export", disabled: !text, action: () => void exportText() },
    ];
    if (host.download) items.push({ label: "Download", icon: "download", action: () => void run(() => host.download!(), "The file could not be downloaded.") });
    if (host.openExternally) items.push({ label: "Open in Default App", action: () => void run(() => host.openExternally!(), "The file could not be opened.") });
    if (host.reveal) items.push({ label: host.revealLabel ?? "Show in Finder", icon: "folder", action: () => void run(() => host.reveal!(), "The file could not be shown.") });
    menuHost.showMenu(event.clientX, event.clientY, items);
  }
</script>

<div class="desk-document">
  <div class="desk-workspace-tools">
    <span class="preview-label" title="EditFiles shows this document's text. It can't edit this format.">Read-only preview</span>
    <span class="doc-actions">
      <button type="button" class="btn-tool" title="Copy All Text" onclick={copyText} disabled={!text}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-copy"></use></svg><span class="ws-label">Copy All Text</span>
      </button>
      {#if host.openExternally}
        <button type="button" class="btn-tool" title="Open in Default App" onclick={() => void run(() => host.openExternally!(), "The file could not be opened.")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-arrow-square-out"></use></svg><span class="ws-label">Open in Default App</span>
        </button>
      {/if}
      <button type="button" class="btn-tool" title="Export as Text…" onclick={() => void exportText()} disabled={!text}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-export"></use></svg><span class="ws-label">Export as Text…</span>
      </button>
    </span>
  </div>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <section class="doc-stage" aria-label="Document text" tabindex="0" oncontextmenu={canvasMenu}>
    {#if loading}
      <p class="desk-empty">Reading the document…</p>
    {:else if error}
      <p class="desk-empty">{error}</p>
    {:else}
      <article class="doc-paper">
        {#each paragraphs as paragraph}<p>{paragraph}</p>{/each}
      </article>
    {/if}
  </section>
</div>

{#if showFooter}
  <footer class="statusbar desk-doc-footer">
    <span class="statusbar-cell">{lineCount} {lineCount === 1 ? "line" : "lines"}</span>
    <span class="statusbar-cell">{text.length} characters</span>
    <span class="statusbar-cell ws-foot-opt">{doc.ext.toUpperCase()}</span>
  </footer>
{/if}

<style>
  .desk-document {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-canvas);
  }
  .desk-workspace-tools {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 12px;
    flex: none;
    margin: 0;
    padding: 12px 16px 8px;
    color: var(--text-secondary);
    font-size: var(--text-xs);
  }
  .doc-actions { display: flex; flex-wrap: nowrap; gap: 8px; margin-left: auto; }
  .preview-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); font-weight: 400; }

  /* 2.15: the document on a white paper sheet, at a readable measure */
  .doc-stage {
    flex: 1;
    min-height: 0;
    overflow: auto;
    scrollbar-gutter: stable;
    padding: 8px 16px 24px;
  }
  .doc-stage:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .doc-paper {
    box-sizing: border-box;
    width: 100%;
    max-width: calc(72ch + 112px);
    min-height: 320px;
    margin: 0 auto;
    padding: 48px 56px;
    border: 1px solid var(--border-strong);
    background: var(--paper);
    color: var(--paper-ink);
    font: 400 var(--text-base)/1.6 var(--font-doc);
    overflow-wrap: break-word;
  }
  .doc-paper p {
    margin: 0 0 0.9em;
    white-space: pre-wrap;
  }
  .doc-paper p:last-child { margin-bottom: 0; }
  .desk-empty { margin: 0; color: var(--text-secondary); font-size: var(--text-sm); }
  .desk-doc-footer { padding-right: 24px; }

  @container workspace (max-width: 600px) {
    .preview-label { display: none; }
    .doc-stage { padding: 4px 8px 16px; }
    .doc-paper { padding: 24px 20px; min-height: 0; }
  }
</style>
