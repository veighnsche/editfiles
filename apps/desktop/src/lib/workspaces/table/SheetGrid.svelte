<script lang="ts">
  // The editable grid. Enter moves down, Tab moves right, arrows move between cells, Escape
  // cancels the cell's edit, and typing into a cell reached by keyboard replaces its value.
  import { tick } from "svelte";

  export let rows: string[][] = [];
  export let label = "Table";
  /** When false, the first row is data and the columns are lettered A, B, C. */
  export let header = true;
  /** Bumped by the workspace after Undo, sorting or inserting, to redraw every cell. */
  export let version = 0;
  /** Cells that match Find, as "row:column", and the one Find is on. */
  export let matches: Set<string> = new Set();
  export let activeMatch = "";
  export let onCellInput: (rowIndex: number, column: number, value: string) => void = () => {};
  /** A cell's edit is finished (focus left it): one Undo step. */
  export let onCellCommit: (rowIndex: number, column: number, before: string, after: string) => void = () => {};
  export let onCellContextMenu:
    | ((event: MouseEvent, rowIndex: number, column: number) => void)
    | null = null;
  export let onCellKeydown:
    | ((event: KeyboardEvent, rowIndex: number, column: number) => void)
    | null = null;
  export let onAddRow: (() => void) | null = null;
  export let onAddColumn: (() => void) | null = null;
  /** Dragging a header's grip onto another header moves the column there. */
  export let onMoveColumn: ((from: number, to: number) => void) | null = null;
  /** Sheet tabs hang from the grid's bottom edge (docs/VISUAL_AUDIT.md 2.16): square bottom corners. */
  export let attached = false;

  let scrollEl: HTMLDivElement | undefined;
  let editStart = "";

  $: columns = Math.max(0, ...rows.map((row) => row.length));
  $: body = header ? rows.slice(1) : rows;
  $: offset = header ? 1 : 0;

  function letter(index: number): string {
    let name = "";
    let n = index + 1;
    while (n > 0) {
      const rem = (n - 1) % 26;
      name = String.fromCharCode(65 + rem) + name;
      n = Math.floor((n - 1) / 26);
    }
    return name;
  }

  function cellEl(rowIndex: number, column: number): HTMLElement | null {
    return scrollEl?.querySelector(`[data-r="${rowIndex}"][data-c="${column}"]`) ?? null;
  }

  /** Focus a cell and select its contents, so typing replaces the value. */
  export async function focusCell(rowIndex: number, column: number) {
    await tick();
    const el = cellEl(rowIndex, column);
    if (!el) return;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function caretAt(el: HTMLElement, edge: "start" | "end"): boolean {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) return true;
    const range = selection.getRangeAt(0);
    if (!range.collapsed) return false;
    const probe = document.createRange();
    probe.selectNodeContents(el);
    if (edge === "start") probe.setEnd(range.startContainer, range.startOffset);
    else probe.setStart(range.endContainer, range.endOffset);
    return probe.toString().length === 0;
  }

  function input(event: Event, rowIndex: number, column: number) {
    onCellInput(rowIndex, column, (event.currentTarget as HTMLElement).textContent ?? "");
  }

  function focusIn(event: FocusEvent) {
    editStart = (event.currentTarget as HTMLElement).textContent ?? "";
  }

  function focusOut(event: FocusEvent, rowIndex: number, column: number) {
    const after = (event.currentTarget as HTMLElement).textContent ?? "";
    if (after !== editStart) onCellCommit(rowIndex, column, editStart, after);
  }

  function keydown(event: KeyboardEvent, rowIndex: number, column: number) {
    onCellKeydown?.(event, rowIndex, column);
    if (event.defaultPrevented) return;
    const el = event.currentTarget as HTMLElement;
    const lastRow = rows.length - 1;
    const firstRow = 0;
    let target: [number, number] | null = null;
    if (event.key === "Enter" && !event.altKey) {
      event.preventDefault();
      target = [event.shiftKey ? Math.max(firstRow, rowIndex - 1) : Math.min(lastRow, rowIndex + 1), column];
    } else if (event.key === "Tab") {
      event.preventDefault();
      if (event.shiftKey) target = column > 0 ? [rowIndex, column - 1] : rowIndex > firstRow ? [rowIndex - 1, columns - 1] : null;
      else target = column < columns - 1 ? [rowIndex, column + 1] : rowIndex < lastRow ? [rowIndex + 1, 0] : null;
    } else if (event.key === "Escape") {
      event.preventDefault();
      el.textContent = editStart;
      onCellInput(rowIndex, column, editStart);
      el.blur();
      return;
    } else if (event.key === "ArrowDown" && !event.shiftKey) {
      event.preventDefault();
      target = [Math.min(lastRow, rowIndex + 1), column];
    } else if (event.key === "ArrowUp" && !event.shiftKey) {
      event.preventDefault();
      target = [Math.max(firstRow, rowIndex - 1), column];
    } else if (event.key === "ArrowRight" && !event.shiftKey && caretAt(el, "end") && column < columns - 1) {
      event.preventDefault();
      target = [rowIndex, column + 1];
    } else if (event.key === "ArrowLeft" && !event.shiftKey && caretAt(el, "start") && column > 0) {
      event.preventDefault();
      target = [rowIndex, column - 1];
    }
    if (target) void focusCell(target[0], target[1]);
  }

  // ---- Moving a column by dragging its header ----
  let dragFrom: number | null = null;
  let dropAt: number | null = null;

  function dragStart(event: DragEvent, column: number) {
    dragFrom = column;
    event.dataTransfer?.setData("application/x-editfiles-column", String(column));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  }

  function dragOver(event: DragEvent, column: number) {
    if (dragFrom === null) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    dropAt = column;
  }

  function drop(event: DragEvent, column: number) {
    if (dragFrom === null) return;
    event.preventDefault();
    const from = dragFrom;
    dragFrom = null;
    dropAt = null;
    if (from !== column) onMoveColumn?.(from, column);
  }

  function dragEnd() {
    dragFrom = null;
    dropAt = null;
  }

  function contextMenu(event: MouseEvent, rowIndex: number, column: number) {
    if (!onCellContextMenu) return;
    event.preventDefault();
    event.stopPropagation();
    onCellContextMenu(event, rowIndex, column);
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="sheet-scroll" class:attached role="region" aria-label={label} tabindex="0" bind:this={scrollEl}>
  {#key version}
    <table>
      <thead>
        <tr>
          <th class="rowno"></th>
          {#if header}
            {#each rows[0] ?? [] as cell, column}
              <th
                contenteditable="true"
                spellcheck="false"
                data-r={0}
                data-c={column}
                class:match={matches.has(`0:${column}`)}
                class:active-match={activeMatch === `0:${column}`}
                class:drop-target={dropAt === column && dragFrom !== column}
                ondragover={(event) => dragOver(event, column)}
                ondrop={(event) => drop(event, column)}
                oninput={(event) => input(event, 0, column)}
                onfocusin={focusIn}
                onfocusout={(event) => focusOut(event, 0, column)}
                oncontextmenu={(event) => contextMenu(event, 0, column)}
                onkeydown={(event) => keydown(event, 0, column)}
              >{#if onMoveColumn}<span
                  class="grip"
                  contenteditable="false"
                  draggable="true"
                  role="presentation"
                  title="Drag to move this column"
                  ondragstart={(event) => dragStart(event, column)}
                  ondragend={dragEnd}
                ></span>{/if}{cell}</th>
            {/each}
          {:else}
            {#each Array.from({ length: columns }, (_, index) => index) as column}
              <th
                class="letter"
                class:drop-target={dropAt === column && dragFrom !== column}
                draggable={onMoveColumn ? "true" : undefined}
                title={onMoveColumn ? "Drag to move this column" : undefined}
                ondragstart={(event) => dragStart(event, column)}
                ondragend={dragEnd}
                ondragover={(event) => dragOver(event, column)}
                ondrop={(event) => drop(event, column)}
                oncontextmenu={(event) => contextMenu(event, -1, column)}
              >{letter(column)}</th>
            {/each}
          {/if}
          {#if onAddColumn}
            <th class="add"><button type="button" title="Add column" aria-label="Add column" onclick={onAddColumn}>+</button></th>
          {/if}
        </tr>
      </thead>
      <tbody>
        {#each body as row, index}
          {@const rowIndex = index + offset}
          <tr>
            <td class="rowno">{index + 1}</td>
            {#each row as cell, column}
              <td
                contenteditable="true"
                spellcheck="false"
                data-r={rowIndex}
                data-c={column}
                class:match={matches.has(`${rowIndex}:${column}`)}
                class:active-match={activeMatch === `${rowIndex}:${column}`}
                oninput={(event) => input(event, rowIndex, column)}
                onfocusin={focusIn}
                onfocusout={(event) => focusOut(event, rowIndex, column)}
                oncontextmenu={(event) => contextMenu(event, rowIndex, column)}
                onkeydown={(event) => keydown(event, rowIndex, column)}
              >{cell}</td>
            {/each}
            {#if onAddColumn}<td class="add-spacer" aria-hidden="true"></td>{/if}
          </tr>
        {/each}
      </tbody>
    </table>
    {#if onAddRow}
      <button type="button" class="add-row" onclick={onAddRow}>+ Add row</button>
    {/if}
  {/key}
</div>

<style>
  .sheet-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
  }
  .sheet-scroll.attached { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--text-sm);
    line-height: 1.45;
  }
  th,
  td {
    min-width: 120px;
    padding: 8px;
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
    font-weight: 500;
    vertical-align: middle;
  }
  th.letter {
    color: var(--text-secondary);
    font-weight: 500;
    text-align: center;
  }
  th.add,
  td.add-spacer,
  .rowno {
    width: 44px;
    min-width: 44px;
  }
  th.add,
  td.add-spacer { border-right: 0; }
  th.add button,
  .add-row {
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    cursor: pointer;
  }
  th.add button {
    display: block;
    width: 100%;
    height: 18px;
    padding: 0;
    font-size: var(--text-base);
    line-height: 18px;
  }
  th.add button:hover,
  .add-row:hover { color: var(--text-primary); }
  .add-row {
    display: block;
    width: 100%;
    /* Past the 44px row-number column and its 1px border, so the text starts with the first column's. */
    padding: 8px 8px 8px calc(44px + 1px + 8px);
    text-align: left;
    font-size: var(--text-xs);
  }
  tbody tr:hover td { background: var(--bg-hover); }
  .rowno {
    text-align: right;
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }
  th .grip {
    /* Out of the flow, so the label starts at the same padding as the cells below it. */
    position: absolute;
    left: 0;
    top: 50%;
    transform: translateY(-50%);
    width: 8px;
    height: 1.2em;
    margin: 0;
    cursor: grab;
    opacity: 0;
    background-image: radial-gradient(circle, var(--text-secondary) 1px, transparent 1.5px);
    background-size: 4px 4px;
    user-select: none;
  }
  th:hover .grip,
  th:focus .grip { opacity: 0.8; }
  th.drop-target { box-shadow: inset 3px 0 0 var(--action-primary); }
  .match { background: var(--highlight-match) !important; }
  .active-match { background: var(--highlight-match-active) !important; }
  th:focus-visible,
  td:focus-visible,
  th:focus,
  td:focus {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
</style>
