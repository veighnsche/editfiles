<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import { readDocBytes, loadWorking, saveWorking } from "./storage";
  import { decodeTextBytes } from "./textCoreWasm";
  import { showToast } from "./ui";
  import { openMenu } from "./menu";
  import { editMenuItems } from "./editMenu";

  export let doc: Doc;

  let text = "";
  let loading = true;
  let error = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  function queueSave() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void saveWorking({ docId: doc.id, kind: "text", text, updatedAt: Date.now() });
    }, 300);
  }

  function onInput() {
    queueSave();
  }

  function flushSave() {
    if (loading) return;
    clearTimeout(timer);
    void saveWorking({ docId: doc.id, kind: "text", text, updatedAt: Date.now() });
  }

  function openEditorMenu(target: HTMLTextAreaElement, x: number, y: number) {
    openMenu(x, y, editMenuItems(target, { saveCopy }));
  }

  function editorMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    openEditorMenu(event.currentTarget as HTMLTextAreaElement, event.clientX, event.clientY);
  }

  function editorKeydown(event: KeyboardEvent) {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLTextAreaElement;
    const rect = target.getBoundingClientRect();
    openEditorMenu(target, rect.left + 32, rect.top + 44);
  }

  function saveCopy() {
    const blob = new Blob([text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = doc.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast("Saved a copy. The original stays untouched.");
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
      const [bytes, working] = await Promise.all([readDocBytes(doc), loadWorking(doc.id)]);
      if (bytes.length > 8 * 1024 * 1024) throw new Error("This text file is larger than the 8 MB preview limit.");
      const original = await decodeTextBytes(bytes);
      text = working?.kind === "text" ? working.text ?? original : original;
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
      oninput={onInput}
      oncontextmenu={editorMenu}
      onkeydown={editorKeydown}
    ></textarea>
  {/if}
</div>

<footer class="desk-window-footer">
  <span>{text ? text.split(/\r\n|\r|\n/).length : 0} lines</span>
  <span>{text.length} characters</span>
  <span>{doc.ext.toUpperCase()}</span>
  <span class="desk-footer-right">Saved</span>
</footer>
