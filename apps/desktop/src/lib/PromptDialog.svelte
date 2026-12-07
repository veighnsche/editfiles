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

<dialog class="modal prompt" bind:this={dialogEl} aria-labelledby="prompt-title" onclose={onClose}>
  <form method="dialog" onsubmit={(event) => { event.preventDefault(); confirm(); }}>
    <header class="modal-head">
      <h2 class="modal-title" id="prompt-title">{title}</h2>
      <button type="button" class="modal-close" aria-label="Close" title="Close" onclick={() => dialogEl?.close()}>
        <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-close" /></svg>
      </button>
    </header>
    <div class="modal-body">
      <label>
        <span>{label}</span>
        {#if inputType === "number"}
          <input bind:this={inputEl} type="number" {min} {max} bind:value />
        {:else}
          <input bind:this={inputEl} type="text" bind:value spellcheck="false" autocomplete="off" />
        {/if}
      </label>
    </div>
    <div class="modal-actions">
      <button type="button" class="btn2" onclick={() => dialogEl?.close()}>Cancel</button>
      <button type="submit" class="btn2 primary" disabled={!String(value).trim()}>{confirmLabel}</button>
    </div>
  </form>
</dialog>

<style>
  .prompt {
    width: min(380px, calc(100vw - 32px));
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  input {
    height: var(--control-md);
    padding: 0 10px;
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-canvas);
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-sm);
  }
  input:focus {
    outline: 2px solid var(--focus-ring);
    outline-offset: -1px;
  }
</style>
