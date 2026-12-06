<script lang="ts">
  import { onMount } from "svelte";
  import type { TextDoc, TextHost, WorkspaceMenuItem } from "../contracts";

  export let doc: TextDoc;
  export let host: TextHost;
  export let showFooter = true;

  let text = "";
  let loading = true;
  let error = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  function queueSave() {
    host.noteChange?.(text);
    clearTimeout(timer);
    timer = setTimeout(() => {
      void host.saveWorking(text);
    }, 300);
  }

  function flushSave() {
    if (loading) return;
    clearTimeout(timer);
    void host.saveWorking(text);
  }

  async function copyText() {
    const selected = document.getSelection()?.toString();
    try {
      await navigator.clipboard.writeText(selected || text);
      host.notify("Copied.");
    } catch {
      host.notify("The browser blocked clipboard access.");
    }
  }

  export async function saveActive() {
    await saveCopy();
  }

  async function saveCopy() {
    await host.saveCopy(text, doc.name);
    host.notify("Saved a copy. The original stays untouched.");
  }

  function openEditorMenu(x: number, y: number) {
    if (!host.showMenu) return;
    const items: WorkspaceMenuItem[] = [
      { label: "Copy", icon: "file-text", action: () => void copyText() },
      { separator: true },
      { label: "Save a copy", icon: "save", action: () => void saveCopy() },
    ];
    host.showMenu(x, y, items);
  }

  function editorMenu(event: MouseEvent) {
    if (!host.showMenu) return;
    event.preventDefault();
    event.stopPropagation();
    openEditorMenu(event.clientX, event.clientY);
  }

  function editorKeydown(event: KeyboardEvent) {
    if (!host.showMenu) return;
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLTextAreaElement;
    const rect = target.getBoundingClientRect();
    openEditorMenu(rect.left + 32, rect.top + 44);
  }

  onMount(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushSave();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flushSave);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flushSave);
    };
  });

  onMount(async () => {
    try {
      const [original, working] = await Promise.all([host.readText(), host.loadWorking()]);
      text = working ?? original;
    } catch (err) {
      error = err instanceof Error ? err.message : "This file could not be read.";
    } finally {
      loading = false;
    }
  });
</script>

<div class="desk-text">
  <div class="desk-workspace-tools">
    <span>{doc.ext.toUpperCase()}</span>
    <span>Detected locally</span>
    <span class="desk-footer-right">
      <button type="button" class="btn-outline" onclick={saveCopy}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-save"></use></svg>Save a copy
      </button>
    </span>
  </div>
  {#if loading}
    <p class="desk-empty">Reading the file…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else}
    <textarea
      class="desk-textarea"
      bind:value={text}
      spellcheck="false"
      aria-label={`Edit ${doc.name}`}
      oninput={queueSave}
      oncontextmenu={editorMenu}
      onkeydown={editorKeydown}
    ></textarea>
  {/if}
</div>

{#if showFooter}
<footer class="desk-window-footer">
  <span>{text ? text.split(/\r\n|\r|\n/).length : 0} lines</span>
  <span>{text.length} characters</span>
  <span>{doc.ext.toUpperCase()}</span>
  <span class="desk-footer-right">Saved</span>
</footer>
{/if}

<style>
  .desk-text {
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
  .desk-footer-right { margin-left: auto; }
  .desk-textarea {
    flex: 1;
    min-height: 0;
    margin-bottom: 14px;
    padding: 18px 20px;
    resize: none;
    border: 1px solid var(--control-border);
    border-radius: 8px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: 400 14px/1.65 var(--font-ui);
  }
  .desk-textarea:focus { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
  .desk-empty { padding: 18px; color: var(--text-secondary); font-size: 13px; }
  @media (max-width: 720px) {
    .desk-workspace-tools { flex-wrap: wrap; }
  }
</style>
