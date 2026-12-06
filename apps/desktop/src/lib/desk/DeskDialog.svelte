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
    <button type="button" onclick={close} aria-label="Close">×</button>
  </div>
  <div class="desk-dialog-body"><slot /></div>
  <div class="desk-dialog-actions"><slot name="actions" /></div>
</dialog>
