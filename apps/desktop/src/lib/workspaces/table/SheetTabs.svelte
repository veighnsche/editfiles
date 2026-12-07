<script lang="ts">
  export let sheets: { name: string }[] = [];
  export let active = 0;
  export let onSelect: (index: number) => void = () => {};
  export let compact = false;
</script>

{#if sheets.length > 1}
  <div class="sheet-tabs" class:compact aria-label="Sheets">
    {#each sheets as sheet, index}
      <button
        type="button"
        class="sheet-tab"
        class:active={index === active}
        aria-pressed={index === active}
        onclick={() => onSelect(index)}
      >{sheet.name}</button>
    {/each}
  </div>
{/if}

<style>
  .sheet-tabs {
    display: flex;
    gap: 4px;
    flex: none;
    min-width: 0;
    margin-bottom: 8px;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .sheet-tabs.compact { margin-bottom: 0; }
  .sheet-tabs::-webkit-scrollbar { display: none; }
  .sheet-tab {
    display: inline-flex;
    align-items: center;
    height: 28px;
    padding: 0 10px;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
    font-weight: 400;
    white-space: nowrap;
    cursor: pointer;
  }
  .sheet-tab.active {
    border-color: var(--action-primary);
    background: var(--bg-hover);
    font-weight: 500;
  }
  .sheet-tab:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }
</style>
