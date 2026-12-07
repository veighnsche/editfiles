<script lang="ts">
  import { onMount, tick } from "svelte";
  import { BLANK_OPTIONS, TEMPLATE_OPTIONS, lastChoice, rememberChoice, type NewChoice } from "./newChoices";

  /** Called with the chosen kind of document. */
  export let onCreate: (choice: NewChoice) => void;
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

<dialog class="new-chooser" bind:this={dialogEl} aria-labelledby="new-chooser-title" onclose={onClose} onkeydown={onKeydown}>
  <form method="dialog" onsubmit={(event) => { event.preventDefault(); create(); }}>
    <h2 id="new-chooser-title">New</h2>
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
    <div class="new-actions">
      <button type="button" class="new-cancel" onclick={() => dialogEl?.close()}>Cancel</button>
      <button type="submit" class="new-create">Create</button>
    </div>
  </form>
</dialog>

<style>
  .new-chooser {
    width: min(560px, calc(100vw - 32px));
    padding: 20px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-dialog, 10px);
    background: var(--bg-surface);
    color: var(--text-primary);
    box-shadow: var(--shadow-float);
    font: inherit;
  }
  .new-chooser::backdrop {
    background: var(--scrim);
  }
  h2 {
    margin: 0 0 12px;
    font-size: var(--text-lg, 17px);
    font-weight: 500;
  }
  fieldset {
    margin: 0 0 14px;
    padding: 0;
    border: 0;
  }
  legend {
    margin: 0 0 6px;
    padding: 0;
    font-size: var(--text-xs, 12px);
    color: var(--text-secondary);
  }
  .new-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 6px;
  }
  .new-option {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 48px;
    padding: 8px 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control, 6px);
    cursor: pointer;
  }
  .new-option:hover {
    background: var(--bg-hover, var(--bg-subtle));
  }
  .new-option.selected {
    border-color: var(--action-primary);
    background: var(--bg-subtle);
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
    font-size: var(--text-sm, 13px);
  }
  .new-option b {
    font-weight: 500;
  }
  .new-option small {
    color: var(--text-secondary);
    font-size: var(--text-2xs, 11px);
  }
  .new-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }
  .new-actions button {
    height: 30px;
    padding: 0 14px;
    border-radius: var(--radius-control, 6px);
    font: inherit;
    font-size: var(--text-sm, 13px);
    cursor: pointer;
  }
  .new-cancel {
    border: 1px solid var(--control-border, var(--border-subtle));
    background: transparent;
    color: var(--text-primary);
  }
  .new-create {
    border: 0;
    background: var(--action-primary);
    color: var(--text-on-action);
  }
  .new-create:hover {
    background: var(--action-primary-hover);
  }
</style>
