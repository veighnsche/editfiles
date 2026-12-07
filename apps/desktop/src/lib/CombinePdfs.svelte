<script lang="ts">
  // Combine PDFs… on the native app: pick PDFs, put them in order, write one new PDF.
  // Every original stays untouched (docs/REDESIGN.md 1.1).
  import { onMount } from "svelte";
  import { ACTIONS } from "./vocabulary";
  import { besideSource, describeWrite, nameOf, writtenFileActions } from "./platform/tauri/paths";
  import type { ToastAction } from "./workspaces/capabilities";

  export let paths: string[] = [];
  export let onClose: () => void = () => {};
  export let onNotify: (message: string, actions?: ToastAction[]) => void = () => {};

  let dialogEl: HTMLDialogElement | undefined;
  let busy = false;

  onMount(() => {
    dialogEl?.showModal();
    if (!paths.length) void addPdfs();
  });

  async function addPdfs() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ multiple: true, directory: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
      const list = Array.isArray(picked) ? picked : picked ? [picked] : [];
      paths = [...paths, ...list.filter((path) => !paths.includes(path))];
    } catch {
      onNotify("The file picker could not open.");
    }
  }

  function move(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= paths.length) return;
    const next = [...paths];
    [next[index], next[target]] = [next[target], next[index]];
    paths = next;
  }

  function remove(index: number) {
    paths = paths.filter((_, position) => position !== index);
  }

  async function combine() {
    if (paths.length < 2 || busy) return;
    busy = true;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(paths[0], "Combined.pdf"),
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const [pages] = await invoke<[number, number]>("merge_pdfs", { sources: paths, destination });
      dialogEl?.close();
      onNotify(
        `Saved ${describeWrite(destination)}: ${pages} pages from ${paths.length} PDFs. The originals are unchanged.`,
        writtenFileActions(destination, { onError: (message) => onNotify(message) }),
      );
    } catch (error) {
      onNotify(typeof error === "string" ? error : "These PDFs could not be combined.");
    } finally {
      busy = false;
    }
  }
</script>

<dialog class="modal combine" bind:this={dialogEl} aria-labelledby="combine-title" onclose={onClose}>
  <header class="modal-head">
    <h2 class="modal-title" id="combine-title">{ACTIONS.combinePdfs.replace("…", "")}</h2>
    <button type="button" class="modal-close" aria-label="Close" title="Close" onclick={() => dialogEl?.close()}>
      <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-close" /></svg>
    </button>
  </header>
  <div class="modal-body">
    <p class="modal-note">They are combined top to bottom into one new PDF.</p>
    {#if paths.length}
      <ol class="list">
        {#each paths as path, index (path)}
          <li>
            <span class="name" title={path}>{nameOf(path)}</span>
            <button type="button" onclick={() => move(index, -1)} disabled={index === 0} aria-label={`Move ${nameOf(path)} up`}>↑</button>
            <button type="button" onclick={() => move(index, 1)} disabled={index === paths.length - 1} aria-label={`Move ${nameOf(path)} down`}>↓</button>
            <button type="button" onclick={() => remove(index)} aria-label={`Remove ${nameOf(path)}`}>×</button>
          </li>
        {/each}
      </ol>
    {:else}
      <p class="modal-note empty">No PDFs yet.</p>
    {/if}
  </div>
  <div class="modal-actions">
    <button type="button" class="btn2 modal-actions-start" onclick={addPdfs}>Add PDFs…</button>
    <button type="button" class="btn2" onclick={() => dialogEl?.close()}>Cancel</button>
    <button type="button" class="btn2 primary" onclick={combine} disabled={paths.length < 2 || busy}>
      {busy ? "Combining…" : "Combine…"}
    </button>
  </div>
</dialog>

<style>
  .combine {
    width: min(460px, calc(100vw - 32px));
  }
  .empty {
    margin: 0;
  }
  .list {
    max-height: 280px;
    overflow: auto;
    margin: 0;
    padding: 0;
    list-style: none;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
  }
  .list li {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 8px;
    border-top: 1px solid var(--border-subtle);
    font-size: var(--text-sm);
  }
  .list li:first-child {
    border-top: 0;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .list button {
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }
  .list button:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .list button:disabled {
    opacity: 0.3;
    cursor: default;
  }
</style>
