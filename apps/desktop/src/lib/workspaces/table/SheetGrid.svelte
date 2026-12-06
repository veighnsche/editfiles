<script lang="ts">
  export let rows: string[][] = [];
  export let label = "Table";
  export let onCellInput: (rowIndex: number, column: number, value: string) => void = () => {};
  export let onCellContextMenu:
    | ((event: MouseEvent, rowIndex: number, column: number) => void)
    | null = null;
  export let onCellKeydown:
    | ((event: KeyboardEvent, rowIndex: number, column: number) => void)
    | null = null;

  function input(event: Event, rowIndex: number, column: number) {
    onCellInput(rowIndex, column, (event.currentTarget as HTMLElement).textContent ?? "");
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="sheet-scroll" role="region" aria-label={label} tabindex="0">
  <table>
    <thead>
      <tr>
        <th class="rowno"></th>
        {#each rows[0] ?? [] as cell, column}
          <th
            contenteditable="true"
            spellcheck="false"
            oninput={(event) => input(event, 0, column)}
            oncontextmenu={(event) => {
              if (!onCellContextMenu) return;
              event.preventDefault();
              event.stopPropagation();
              onCellContextMenu(event, 0, column);
            }}
            onkeydown={(event) => onCellKeydown?.(event, 0, column)}
          >{cell}</th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each rows.slice(1) as row, rowIndex}
        <tr>
          <td class="rowno">{rowIndex + 1}</td>
          {#each row as cell, column}
            <td
              contenteditable="true"
              spellcheck="false"
              oninput={(event) => input(event, rowIndex + 1, column)}
              oncontextmenu={(event) => {
                if (!onCellContextMenu) return;
                event.preventDefault();
                event.stopPropagation();
                onCellContextMenu(event, rowIndex + 1, column);
              }}
              onkeydown={(event) => onCellKeydown?.(event, rowIndex + 1, column)}
            >{cell}</td>
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
</div>

<style>
  .sheet-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: var(--bg-surface);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
    line-height: 1.45;
  }
  th,
  td {
    min-width: 120px;
    padding: 7px 9px;
    border-right: 1px solid var(--border-subtle);
    border-bottom: 1px solid var(--border-subtle);
    text-align: left;
    vertical-align: top;
    white-space: pre-wrap;
  }
  th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--bg-subtle);
    color: var(--text-primary);
    font-weight: 600;
  }
  tbody tr:hover td { background: var(--bg-hover); }
  .rowno {
    width: 44px;
    min-width: 44px;
    text-align: right;
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }
  th:focus-visible,
  td:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
</style>
