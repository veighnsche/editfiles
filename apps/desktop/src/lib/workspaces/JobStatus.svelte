<script lang="ts">
  import { onDestroy } from "svelte";
  import { ACTIONS } from "../vocabulary";
  import { formatCount } from "../format";

  /**
   * The shared job line (docs/LARGE_FILES_PLAN.md 4.2): label, bar, Cancel.
   * It appears only after 400 ms, so short work never flashes a progress bar.
   */
  export let label = "";
  export let done = 0;
  export let total: number | undefined = undefined;
  export let active = false;
  export let onCancel: (() => void) | undefined = undefined;

  let shown = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  $: if (active) {
    if (!timer && !shown) {
      timer = setTimeout(() => {
        timer = undefined;
        shown = true;
      }, 400);
    }
  } else {
    if (timer) clearTimeout(timer);
    timer = undefined;
    shown = false;
  }

  $: percent = total && total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null;
  // The caller owns the words ("Adding 3 of 20…"); the component owns the bar and Cancel.
  $: detail = label || (done > 0 ? formatCount(done) : "");

  onDestroy(() => {
    if (timer) clearTimeout(timer);
  });

  function cancel() {
    onCancel?.();
  }
</script>

{#if active && shown}
  <div class="job-status" role="status" aria-live="polite">
    <span class="job-label">{detail}</span>
    {#if percent !== null}
      <span class="job-bar" aria-hidden="true"><span class="job-fill" style:width={`${percent}%`}></span></span>
    {/if}
    {#if onCancel}
      <button type="button" class="job-cancel" onclick={cancel}>{ACTIONS.cancel}</button>
    {/if}
  </div>
{/if}

<style>
  .job-status {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 24px;
    padding: 4px 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-size: var(--text-xs);
    box-shadow: var(--shadow-float);
  }
  .job-label {
    flex: none;
    white-space: nowrap;
    color: var(--text-primary);
  }
  .job-bar {
    flex: 1;
    min-width: 80px;
    height: 4px;
    overflow: hidden;
    border-radius: 2px;
    background: var(--bg-subtle);
  }
  .job-fill {
    display: block;
    height: 100%;
    background: var(--action-primary);
    transition: width 120ms linear;
  }
  .job-cancel {
    flex: none;
    padding: 2px 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    color: var(--text-primary);
    font: inherit;
    cursor: pointer;
  }
  .job-cancel:hover {
    background: var(--bg-hover, var(--bg-subtle));
  }
  @media (prefers-reduced-motion: reduce) {
    .job-fill {
      transition: none;
    }
  }
</style>
