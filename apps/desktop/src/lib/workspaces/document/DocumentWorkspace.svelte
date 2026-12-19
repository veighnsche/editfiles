<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { ACTIONS } from "../../vocabulary.ts";
  import { isJobCancelled, type JobProgress } from "../jobs";
  import JobStatus from "../JobStatus.svelte";
  import type { DocumentDoc, DocumentHost, WorkspaceMenuItem } from "../contracts";

  export let doc: DocumentDoc;
  export let host: DocumentHost;
  export let showFooter = true;

  /** A 256 MB document would otherwise build millions of DOM nodes. */
  const MAX_PARAGRAPHS = 2000;
  /** Ordinary documents keep every paragraph; only a huge text is windowed. */
  const LARGE_TEXT_BYTES = 4 * 1024 * 1024;

  let text = "";
  let loading = true;
  let error = "";
  let progress: JobProgress | null = null;
  let controller: AbortController | null = null;
  let zoom = 1;
  let copied = false;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  const ZOOM_MIN = 0.75;
  const ZOOM_MAX = 2;
  const ZOOM_STEP = 0.125;

  export function zoomIn() {
    zoom = Math.min(ZOOM_MAX, Math.round((zoom + ZOOM_STEP) * 1000) / 1000);
  }

  export function zoomOut() {
    zoom = Math.max(ZOOM_MIN, Math.round((zoom - ZOOM_STEP) * 1000) / 1000);
  }

  export function actualSize() {
    zoom = 1;
  }

  function firstParagraphs(source: string, limit: number): { list: string[]; truncated: boolean } {
    const list: string[] = [];
    let index = 0;
    while (index <= source.length && list.length < limit) {
      let end = source.indexOf("\n", index);
      if (end < 0) end = source.length;
      const line = source.slice(index, end).replace(/\s+$/, "");
      if (line.trim() !== "") list.push(line);
      index = end + 1;
    }
    return { list, truncated: index < source.length };
  }

  function countLines(source: string): number {
    if (!source) return 0;
    let lines = 1;
    for (let index = source.indexOf("\n"); index >= 0; index = source.indexOf("\n", index + 1)) {
      lines += 1;
    }
    return lines;
  }

  // One paragraph per line of text, so DOCX and RTF space their paragraphs the same way.
  $: visible = firstParagraphs(text, text.length > LARGE_TEXT_BYTES ? MAX_PARAGRAPHS : Number.POSITIVE_INFINITY);
  $: lineCount = countLines(text);

  onMount(() => {
    void load();
  });

  onDestroy(() => {
    clearTimeout(copiedTimer);
    controller?.abort();
  });

  async function load() {
    const abort = new AbortController();
    controller = abort;
    try {
      text = await host.readText({
        signal: abort.signal,
        onProgress: (next) => {
          progress = next;
        },
      });
    } catch (err) {
      error = isJobCancelled(err)
        ? "Cancelled."
        : err instanceof Error
          ? err.message
          : "This document could not be read.";
    } finally {
      loading = false;
      progress = null;
      controller = null;
    }
  }

  function cancelRead() {
    controller?.abort();
  }

  export async function copyAll() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (copied = false), 1500);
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
    const show = host.showMenu;
    if (!show) return;
    event.preventDefault();
    event.stopPropagation();
    const selected = window.getSelection()?.toString() ?? "";
    const items: WorkspaceMenuItem[] = [
      selected
        ? { label: "Copy", icon: "copy", shortcut: "⌘C", action: () => void copySelection(selected) }
        : { label: ACTIONS.copyAllText, icon: "copy", disabled: !text, action: () => void copyAll() },
      { separator: true },
      { label: "Export as Text…", icon: "export", disabled: !text, action: () => void exportText() },
    ];
    if (host.download) items.push({ label: "Download", icon: "download", action: () => void run(() => host.download!(), "The file could not be downloaded.") });
    if (host.openExternally) items.push({ label: ACTIONS.openInDefaultApp, action: () => void run(() => host.openExternally!(), "The file could not be opened.") });
    if (host.reveal) items.push({ label: host.revealLabel ?? "Show in Finder", icon: "folder", action: () => void run(() => host.reveal!(), "The file could not be shown.") });
    show(event.clientX, event.clientY, items);
  }
</script>

<div class="desk-document" style:--doc-zoom={zoom}>
  <div class="desk-workspace-tools">
    <span class="preview-label" title="EditFiles shows this document's text. It can't edit this format.">Read-only preview</span>
    <span class="doc-actions">
      <button type="button" class="btn-tool" title={ACTIONS.copyAllText} onclick={() => void copyAll()} disabled={!text}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={copied ? "#i-check" : "#i-copy"}></use></svg><span class="ws-label">{copied ? "Copied" : ACTIONS.copyAllText}</span>
      </button>
      <button type="button" class="btn-tool" title="Export as Text…" onclick={() => void exportText()} disabled={!text}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-export"></use></svg><span class="ws-label">Export as Text…</span>
      </button>
    </span>
  </div>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <section class="doc-stage" aria-label="Document text" tabindex="0" oncontextmenu={canvasMenu}>
    {#if loading}
      <p class="desk-empty">Reading the document…</p>
      <JobStatus
        label={progress?.label ?? "Reading the document…"}
        done={progress?.done ?? 0}
        total={progress?.total}
        active={loading}
        onCancel={cancelRead}
      />
    {:else if error}
      <p class="desk-empty">{error}</p>
    {:else}
      {#if visible.truncated}
        <p class="desk-empty doc-note">
          Showing the first {MAX_PARAGRAPHS.toLocaleString()} paragraphs of this large document.
          Copy All Text copies all of it.
        </p>
      {/if}
      <article class="doc-paper">
        {#each visible.list as paragraph}<p>{paragraph}</p>{/each}
      </article>
    {/if}
  </section>
</div>

{#if showFooter}
  <footer class="statusbar desk-doc-footer">
    <!-- Format on the left, counts on the right, as in the Text and Spreadsheet footers (2.6). -->
    <span class="statusbar-cell ws-foot-opt">{doc.ext.toUpperCase()}</span>
    <span class="statusbar-end">
      <span class="statusbar-cell">{lineCount} {lineCount === 1 ? "line" : "lines"}</span>
      <span class="statusbar-cell">{text.length} {text.length === 1 ? "character" : "characters"}</span>
    </span>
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
    font: 400 calc(var(--text-base) * var(--doc-zoom, 1))/1.6 var(--font-doc);
    overflow-wrap: break-word;
  }
  .doc-paper p {
    margin: 0 0 0.9em;
    white-space: pre-wrap;
  }
  .doc-paper p:last-child { margin-bottom: 0; }
  .desk-empty { margin: 0; color: var(--text-secondary); font-size: var(--text-sm); }
  .doc-note { margin: 0 0 10px; max-width: calc(72ch + 112px); margin-left: auto; margin-right: auto; }
  .desk-doc-footer { padding-right: 24px; }

  @container workspace (max-width: 600px) {
    .preview-label { display: none; }
    /* 12px sides, the same as the Text and Spreadsheet workspaces at this width. */
    .desk-workspace-tools { padding: 8px 12px; }
    .doc-stage { padding: 0 12px 12px; scrollbar-gutter: auto; }
    .doc-paper { padding: 24px 20px; min-height: 0; }
  }
</style>
