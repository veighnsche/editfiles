<script lang="ts">
  export let open = false;
  export let title = "";
  export let extraClass = "";
  export let onClose: () => void = () => {};

  let dialogEl: HTMLDialogElement | undefined;

  $: if (dialogEl) {
    if (open && !dialogEl.open) dialogEl.showModal();
    if (!open && dialogEl.open) dialogEl.close();
  }

  function close() {
    onClose();
  }
</script>

<dialog class="desk-dialog {extraClass}" bind:this={dialogEl} aria-label={title} onclose={close}>
  <div class="desk-dialog-head">
    <b>{title}</b>
    <button type="button" class="desk-dialog-close" onclick={close} aria-label="Close" title="Close">
      <svg aria-hidden="true" viewBox="0 0 10 10" width="10" height="10"><path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" stroke-width="1" fill="none" stroke-linecap="square" /></svg>
    </button>
  </div>
  <div class="desk-dialog-body"><slot /></div>
  <div class="desk-dialog-actions"><slot name="actions" /></div>
</dialog>

<style>
  .desk-dialog-close {
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    padding: 0;
    font-size: inherit;
  }
  .desk-dialog-close:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
</style>
