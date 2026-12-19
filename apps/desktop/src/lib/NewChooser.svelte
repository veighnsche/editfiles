<script lang="ts">
  import { onMount, tick } from "svelte";
  import { BLANK_OPTIONS, TEMPLATE_OPTIONS, lastChoice, rememberChoice, type NewChoice } from "./newChoices";

  /** Called with the chosen kind of document. */
  export let onCreate: (choice: NewChoice) => void;
  export let onClipboard: (() => void) | undefined = undefined;
  export let onClose: () => void = () => {};

  let dialogEl: HTMLDialogElement | undefined;
  let selected: NewChoice = lastChoice();

  onMount(() => {
    dialogEl?.showModal();
    void tick().then(() => {
      dialogEl?.querySelector<HTMLInputElement>(`input[value="${selected}"]`)?.focus();
    });
  });

  function create() {
    rememberChoice(selected);
    dialogEl?.close();
    onCreate(selected);
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      create();
    }
  }
</script>

<dialog class="modal new-chooser" bind:this={dialogEl} aria-labelledby="new-chooser-title" onclose={onClose} onkeydown={onKeydown}>
  <form method="dialog" onsubmit={(event) => { event.preventDefault(); create(); }}>
    <header class="modal-head">
      <h2 class="modal-title" id="new-chooser-title">New</h2>
      <button type="button" class="modal-close" aria-label="Close" title="Close" onclick={() => dialogEl?.close()}>
        <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-close" /></svg>
      </button>
    </header>
    <div class="modal-body">
      <fieldset>
        <legend>Blank</legend>
        <div class="new-grid">
          {#each BLANK_OPTIONS as option}
            <label class="new-option" class:selected={selected === option.id}>
              <input type="radio" name="new-choice" value={option.id} bind:group={selected} ondblclick={create} />
              <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href={`#i-${option.icon}`}></use></svg>
              <span><b>{option.label}</b><small>{option.detail}</small></span>
            </label>
          {/each}
        </div>
      </fieldset>
      <fieldset>
        <legend>From a template</legend>
        <div class="new-grid">
          {#each TEMPLATE_OPTIONS as option}
            <label class="new-option" class:selected={selected === option.id}>
              <input type="radio" name="new-choice" value={option.id} bind:group={selected} ondblclick={create} />
              <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href={`#i-${option.icon}`}></use></svg>
              <span><b>{option.label}</b></span>
            </label>
          {/each}
        </div>
      </fieldset>
    </div>
    <div class="modal-actions">
      {#if onClipboard}
        <button
          type="button"
          class="btn2 modal-actions-left"
          onclick={() => {
            dialogEl?.close();
            onClipboard?.();
          }}>New from Clipboard</button
        >
      {/if}
      <button type="button" class="btn2" onclick={() => dialogEl?.close()}>Cancel</button>
      <button type="submit" class="btn2 primary">Create</button>
    </div>
  </form>
</dialog>

<style>
  .new-chooser {
    width: min(560px, calc(100vw - 32px));
  }
  fieldset {
    margin: 0 0 16px;
    padding: 0;
    border: 0;
  }
  fieldset:last-child {
    margin-bottom: 0;
  }
  legend {
    margin: 0 0 8px;
    padding: 0;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .new-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 8px;
  }
  .new-option {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 48px;
    padding: 8px 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    cursor: pointer;
  }
  .new-option:hover {
    background: var(--bg-hover);
  }
  /* 2.12: a selected item is the wash with a primary icon. */
  .new-option.selected {
    background: var(--selection-bg);
    color: var(--selection-text);
  }
  .new-option.selected .ico {
    color: var(--selection-icon);
  }
  .new-option:has(input:focus-visible) {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }
  .new-option input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .new-option .ico {
    width: 20px;
    height: 20px;
    flex: none;
    color: var(--text-secondary);
  }
  .new-option span {
    display: flex;
    flex-direction: column;
    min-width: 0;
    font-size: var(--text-sm);
  }
  .new-option b {
    font-weight: 500;
  }
  .new-option small {
    color: var(--text-secondary);
    font-size: var(--text-2xs);
  }
  .modal-actions-left {
    margin-right: auto;
  }
</style>
