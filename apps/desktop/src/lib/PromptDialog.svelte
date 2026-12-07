<script lang="ts">
  // A small modal that asks for one value, such as a new name (Rename…) or a page number
  // (Go to Page…). Enter confirms, Escape cancels.
  import { onMount, tick } from "svelte";

  export let title: string;
  export let label: string;
  export let value = "";
  export let confirmLabel = "OK";
  export let inputType: "text" | "number" = "text";
  export let min: number | undefined = undefined;
  export let max: number | undefined = undefined;
  /** For a file name: select the name without its extension, like Finder. */
  export let selectStem = false;
  export let onConfirm: (value: string) => void;
  export let onClose: () => void = () => {};

  let dialogEl: HTMLDialogElement | undefined;
  let inputEl: HTMLInputElement | undefined;

  onMount(() => {
    dialogEl?.showModal();
    void tick().then(() => {
      if (!inputEl) return;
      inputEl.focus();
      const dot = value.lastIndexOf(".");
      if (selectStem && inputType === "text" && dot > 0) inputEl.setSelectionRange(0, dot);
      else inputEl.select();
    });
  });

  function confirm() {
    const next = value.trim();
    if (!next) return;
    dialogEl?.close();
    onConfirm(next);
  }
</script>

<dialog class="prompt" bind:this={dialogEl} aria-labelledby="prompt-title" onclose={onClose}>
  <form method="dialog" onsubmit={(event) => { event.preventDefault(); confirm(); }}>
    <h2 id="prompt-title">{title}</h2>
    <label>
      <span>{label}</span>
      {#if inputType === "number"}
        <input bind:this={inputEl} type="number" {min} {max} bind:value />
      {:else}
        <input bind:this={inputEl} type="text" bind:value spellcheck="false" autocomplete="off" />
      {/if}
    </label>
    <div class="prompt-actions">
      <button type="button" class="prompt-cancel" onclick={() => dialogEl?.close()}>Cancel</button>
      <button type="submit" class="prompt-confirm" disabled={!String(value).trim()}>{confirmLabel}</button>
    </div>
  </form>
</dialog>

<style>
  .prompt {
    width: min(380px, calc(100vw - 32px));
    padding: 20px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-dialog, 10px);
    background: var(--bg-surface);
    color: var(--text-primary);
    box-shadow: var(--shadow-float);
    font: inherit;
  }
  .prompt::backdrop {
    background: var(--scrim);
  }
  h2 {
    margin: 0 0 12px;
    font-size: var(--text-lg, 17px);
    font-weight: 600;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: var(--text-xs, 12px);
    color: var(--text-secondary);
  }
  input {
    height: 32px;
    padding: 0 10px;
    border: 1px solid var(--control-border, var(--border-subtle));
    border-radius: var(--radius-control, 6px);
    background: var(--bg-canvas);
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-sm, 13px);
  }
  .prompt-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
  }
  .prompt-actions button {
    height: 30px;
    padding: 0 14px;
    border-radius: var(--radius-control, 6px);
    font: inherit;
    font-size: var(--text-sm, 13px);
    cursor: pointer;
  }
  .prompt-cancel {
    border: 1px solid var(--control-border, var(--border-subtle));
    background: transparent;
    color: var(--text-primary);
  }
  .prompt-confirm {
    border: 0;
    background: var(--action-primary);
    color: var(--text-on-action);
  }
  .prompt-confirm:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
