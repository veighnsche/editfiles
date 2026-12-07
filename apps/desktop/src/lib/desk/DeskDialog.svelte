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
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-close"></use></svg>
    </button>
  </div>
  <div class="desk-dialog-body"><slot /></div>
  <div class="desk-dialog-actions"><slot name="actions" /></div>
</dialog>

<style>
  /* Same close control as the native .modal-close (app.css, 2.8). */
  .desk-dialog-close {
    width: var(--control-md);
    height: var(--control-md);
    display: grid;
    place-items: center;
    padding: 0;
    font-size: inherit;
  }
  .desk-dialog-close .ico { width: 16px; height: 16px; }
  .desk-dialog-close:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
</style>
