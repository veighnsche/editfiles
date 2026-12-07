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

<dialog class="combine" bind:this={dialogEl} aria-labelledby="combine-title" onclose={onClose}>
  <h2 id="combine-title">{ACTIONS.combinePdfs.replace("…", "")}</h2>
  <p class="note">They are combined top to bottom into one new PDF.</p>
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
    <p class="empty">No PDFs yet.</p>
  {/if}
  <div class="actions">
    <button type="button" class="secondary" onclick={addPdfs}>Add PDFs…</button>
    <span class="spacer"></span>
    <button type="button" class="secondary" onclick={() => dialogEl?.close()}>Cancel</button>
    <button type="button" class="primary" onclick={combine} disabled={paths.length < 2 || busy}>
      {busy ? "Combining…" : "Combine…"}
    </button>
  </div>
</dialog>

<style>
  .combine {
    width: min(460px, calc(100vw - 32px));
    padding: 20px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-dialog, 10px);
    background: var(--bg-surface);
    color: var(--text-primary);
    box-shadow: var(--shadow-float);
    font: inherit;
  }
  .combine::backdrop {
    background: var(--scrim);
  }
  h2 {
    margin: 0 0 4px;
    font-size: var(--text-lg, 17px);
    font-weight: 600;
  }
  .note,
  .empty {
    margin: 0 0 12px;
    font-size: var(--text-xs, 12px);
    color: var(--text-secondary);
  }
  .list {
    max-height: 280px;
    overflow: auto;
    margin: 0 0 12px;
    padding: 0;
    list-style: none;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control, 6px);
  }
  .list li {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 8px;
    border-top: 1px solid var(--border-subtle);
    font-size: var(--text-sm, 13px);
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
    border-radius: var(--radius-control, 6px);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }
  .list button:hover:not(:disabled) {
    background: var(--bg-subtle);
    color: var(--text-primary);
  }
  .list button:disabled {
    opacity: 0.3;
    cursor: default;
  }
  .actions {
    display: flex;
    gap: 8px;
  }
  .spacer {
    flex: 1;
  }
  .actions button {
    height: 30px;
    padding: 0 14px;
    border-radius: var(--radius-control, 6px);
    font: inherit;
    font-size: var(--text-sm, 13px);
    cursor: pointer;
  }
  .secondary {
    border: 1px solid var(--control-border, var(--border-subtle));
    background: transparent;
    color: var(--text-primary);
  }
  .primary {
    border: 0;
    background: var(--action-primary);
    color: var(--text-on-action);
  }
  .primary:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
