<script lang="ts">
  // Inspect (docs/REDESIGN.md 9.3): for each column of the whole sheet, how many values,
  // empty cells and distinct values it has, its smallest and largest value, and for numbers
  // the sum and average. Read-only; an empty count opens Filter Rows on those rows.
  import type { ColumnStats } from "../transforms";

  export let stats: ColumnStats[] | null = null;
  export let error = "";
  export let scope = "";
  export let onEmpty: (column: number) => void = () => {};
  export let onRefresh: () => void = () => {};
  export let onClose: () => void = () => {};

  const KINDS: Record<ColumnStats["kind"], string> = {
    number: "Numbers",
    date: "Dates",
    text: "Text",
    mixed: "Numbers and text",
    empty: "Empty",
  };

  const count = (value: number) => value.toLocaleString("en-US");
  const number = (value: number | null) =>
    value === null ? "" : value.toLocaleString("en-US", { maximumFractionDigits: Math.abs(value) < 1000 ? 4 : 2 });

  function keydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside class="inspect-panel" aria-label="Inspect columns" onkeydown={keydown}>
  <header>
    <h2>Inspect Columns</h2>
    <button type="button" class="close" aria-label="Close" onclick={onClose}>×</button>
  </header>
  {#if error}
    <p class="error">{error}</p>
  {:else if !stats}
    <p class="note" aria-live="polite">Reading every row…</p>
  {:else}
    <div class="columns">
      {#each stats as column, index (index)}
        <section aria-label={column.name}>
          <h3 title={column.name}>{column.name}</h3>
          <p class="kind">{KINDS[column.kind]}</p>
          <dl>
            <dt>Values</dt><dd>{count(column.count)}</dd>
            <dt>Empty</dt>
            <dd>
              {#if column.empty > 0}
                <button type="button" class="link" title="Show only the rows where this column is empty" onclick={() => onEmpty(index)}>{count(column.empty)}</button>
              {:else}0{/if}
            </dd>
            <dt>Distinct</dt><dd>{count(column.unique)}</dd>
            {#if column.min !== null}
              <dt>{column.kind === "text" || column.kind === "mixed" ? "First" : "Smallest"}</dt><dd title={column.min}>{column.min}</dd>
              <dt>{column.kind === "text" || column.kind === "mixed" ? "Last" : "Largest"}</dt><dd title={column.max}>{column.max}</dd>
            {/if}
            {#if column.sum !== null}
              <dt>Sum</dt><dd>{number(column.sum)}</dd>
              <dt>Average</dt><dd>{number(column.average)}</dd>
            {/if}
          </dl>
        </section>
      {/each}
    </div>
  {/if}
  <footer>
    <p class="note">{scope ? `Counts ${scope}.` : ""}</p>
    <button type="button" class="refresh" disabled={!stats && !error} onclick={onRefresh}>Count again</button>
  </footer>
</aside>

<style>
  .inspect-panel {
    width: 300px;
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px;
    border-left: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-primary);
    font-size: 12px;
    min-height: 0;
    overflow: auto;
  }
  header { display: flex; align-items: center; justify-content: space-between; }
  h2 { margin: 0; font-size: 13px; font-weight: 500; }
  .close {
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-secondary);
    font-size: 16px;
    cursor: pointer;
  }
  .close:hover { background: var(--bg-hover); }
  .columns { display: flex; flex-direction: column; gap: 16px; }
  section { padding: 0; border: 0; background: none; }
  h3 { margin: 0; font-size: 12px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kind { margin: 2px 0 6px; color: var(--text-secondary); font-size: 11px; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; margin: 0; }
  dt { color: var(--text-secondary); }
  dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--action-primary);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }
  .note { margin: 0; color: var(--text-secondary); font-size: 11px; }
  .error { margin: 0; color: var(--file-pdf); }
  footer {
    position: sticky;
    bottom: -12px;
    margin: auto -14px -12px;
    padding: 10px 14px 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-surface);
  }
  .refresh {
    height: 28px;
    padding: 0 10px;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
  }
  .refresh:disabled { border-color: var(--border-subtle); background: transparent; color: var(--text-secondary); cursor: default; }
</style>
