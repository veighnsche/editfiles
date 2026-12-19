<script lang="ts">
  import { tick } from "svelte";
  import type { WorkspaceMenuItem } from "../contracts";
  import {
    allExpandableIds,
    buildJsonTree,
    buildXmlTree,
    defaultExpanded,
    flattenTree,
    type TreeNode,
  } from "./structuredTree";

  export let text: string;
  export let format: "json" | "xml";
  export let onCopy: (value: string, message: string) => void;
  export let onOpenUrl: ((url: string) => void) | undefined = undefined;
  export let onShowMenu: ((x: number, y: number, items: WorkspaceMenuItem[]) => void) | undefined = undefined;

  let filter = "";
  let filterInput: HTMLInputElement | undefined;
  let listEl: HTMLDivElement | undefined;
  let expanded = new Set<string>();
  let selectedId = "";
  let builtFor = "";
  let result: ReturnType<typeof buildJsonTree> = { root: null, count: 0, truncated: false, error: "" };

  export async function focusFilter() {
    await tick();
    filterInput?.focus();
    filterInput?.select();
  }

  function focusRow(id: string) {
    selectedId = id;
    void tick().then(() => {
      const el = listEl?.querySelector<HTMLElement>(`[data-tree-id="${CSS.escape(id)}"]`);
      el?.focus({ preventScroll: false });
      el?.scrollIntoView({ block: "nearest" });
    });
  }

  $: key = `${format}:${text}`;
  $: if (key !== builtFor) {
    builtFor = key;
    result = format === "json" ? buildJsonTree(text) : buildXmlTree(text);
    expanded = defaultExpanded(result.root, 1);
    selectedId = result.root?.id ?? "";
  }

  $: rows = flattenTree(result.root, expanded, filter);
  $: selected = rows.find((row) => row.id === selectedId) ?? result.root;

  function toggle(id: string) {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expanded = next;
  }

  function expandAll() {
    expanded = allExpandableIds(result.root);
  }

  function collapseAll() {
    expanded = result.root ? new Set([result.root.id]) : new Set();
  }

  function onRowKeydown(event: KeyboardEvent, index: number, node: TreeNode) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = rows[index + 1];
      if (next) focusRow(next.id);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const prev = rows[index - 1];
      if (prev) focusRow(prev.id);
    } else if (event.key === "ArrowRight" && node.children?.length) {
      event.preventDefault();
      if (!expanded.has(node.id)) toggle(node.id);
      else if (rows[index + 1]) focusRow(rows[index + 1].id);
    } else if (event.key === "ArrowLeft" && node.children?.length && expanded.has(node.id)) {
      event.preventDefault();
      toggle(node.id);
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c") {
      event.preventDefault();
      onCopy(node.copyValue, `Copied value of ${node.key}.`);
    }
  }

  function rowMenu(event: MouseEvent, node: TreeNode) {
    if (!onShowMenu) return;
    event.preventDefault();
    selectedId = node.id;
    const items: WorkspaceMenuItem[] = [
      { label: "Copy Value", icon: "copy", shortcut: "⌘C", action: () => onCopy(node.copyValue, `Copied value of ${node.key}.`) },
      { label: "Copy Path", icon: "copy", action: () => onCopy(node.path, "Copied path.") },
      { separator: true },
      { label: "Expand All", action: expandAll },
      { label: "Collapse All", action: collapseAll },
    ];
    onShowMenu(event.clientX, event.clientY, items);
  }
</script>

<div class="tree-wrap">
  <div class="tree-bar">
    <input
      bind:this={filterInput}
      type="search"
      class="tree-filter"
      bind:value={filter}
      placeholder="Filter keys or values…"
      aria-label="Filter tree"
    />
    <span class="tree-count">
      {rows.length.toLocaleString("en-US")} {rows.length === 1 ? "node" : "nodes"}{result.truncated ? " (capped at 25,000)" : ""}
    </span>
    <span class="tree-actions">
      <button type="button" class="btn-tool" onclick={expandAll}>Expand All</button>
      <button type="button" class="btn-tool" onclick={collapseAll}>Collapse</button>
    </span>
  </div>

  {#if result.error}
    <p class="tree-error">{result.error}</p>
  {:else if !rows.length}
    <p class="tree-empty">No nodes match "{filter}".</p>
  {:else}
    <div class="tree-list" bind:this={listEl} role="tree" aria-label={`${format.toUpperCase()} structure`}>
      {#each rows as node, index (node.id)}
        {@const hasChildren = Boolean(node.children?.length)}
        {@const isOpen = filter.trim() ? true : expanded.has(node.id)}
        <div
          class="tree-row"
          class:selected={selected?.id === node.id}
          data-tree-id={node.id}
          role="treeitem"
          aria-expanded={hasChildren ? isOpen : undefined}
          aria-selected={selected?.id === node.id}
          tabindex={selected?.id === node.id ? 0 : -1}
          style:padding-left={`${12 + node.depth * 16}px`}
          onclick={() => (selectedId = node.id)}
          ondblclick={() => hasChildren && toggle(node.id)}
          onkeydown={(event) => onRowKeydown(event, index, node)}
          oncontextmenu={(event) => rowMenu(event, node)}
        >
          {#if hasChildren}
            <button
              type="button"
              class="tree-disclosure"
              aria-label={isOpen ? `Collapse ${node.key}` : `Expand ${node.key}`}
              onclick={(event) => { event.stopPropagation(); toggle(node.id); }}
            >{isOpen ? "▾" : "▸"}</button>
          {:else}
            <span class="tree-disclosure-spacer" aria-hidden="true"></span>
          {/if}
          <span class="tree-key kind-{node.kind}">{node.key}</span>
          {#if node.summary}
            <span class="tree-summary">{node.summary}</span>
          {/if}
          {#if node.displayValue !== undefined}
            {#if format === "json" || node.kind === "attribute"}<span class="tree-colon">:</span>{/if}
            {#if node.url && onOpenUrl}
              <button
                type="button"
                class="tree-link"
                title={`Open ${node.url}`}
                onclick={(event) => { event.stopPropagation(); onOpenUrl?.(node.url!); }}
              >{node.displayValue}</button>
            {:else}
              <span class="tree-val kind-{node.kind}">{node.displayValue}</span>
            {/if}
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if selected}
    <div class="tree-selection">
      <code class="tree-path" title={selected.path}>{selected.path}</code>
      <span class="tree-selection-actions">
        <button type="button" class="btn-tool" onclick={() => onCopy(selected.copyValue, `Copied value of ${selected.key}.`)}>Copy Value</button>
        <button type="button" class="btn-tool" onclick={() => onCopy(selected.path, "Copied path.")}>Copy Path</button>
      </span>
    </div>
  {/if}
</div>

<style>
  .tree-wrap {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    margin-bottom: 16px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
    overflow: hidden;
  }
  .tree-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .tree-filter {
    flex: 1;
    min-width: 120px;
    max-width: 280px;
    height: var(--control-sm);
    padding: 0 8px;
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
  }
  .tree-count { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .tree-actions { margin-left: auto; display: flex; gap: 6px; }
  .tree-list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 6px 0;
    font-family: var(--font-mono);
    font-size: calc(var(--text-sm) * var(--text-zoom, 1));
    line-height: 1.65;
  }
  .tree-row {
    display: flex;
    align-items: baseline;
    gap: 4px;
    padding-right: 16px;
    white-space: nowrap;
    cursor: default;
  }
  .tree-row:hover { background: var(--bg-hover); }
  .tree-row.selected { background: var(--selection-bg); }
  .tree-row:focus-visible { outline: 1px solid var(--focus-ring); outline-offset: -1px; }
  .tree-disclosure {
    width: 16px;
    flex: none;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    cursor: pointer;
  }
  .tree-disclosure-spacer { width: 16px; flex: none; display: inline-block; }
  .tree-key { color: var(--syntax-property); }
  .tree-key.kind-element { color: var(--syntax-tag); }
  .tree-key.kind-attribute { color: var(--syntax-property); }
  .tree-colon { color: var(--syntax-punctuation); margin-right: 4px; }
  .tree-summary { color: var(--text-secondary); font-size: var(--text-xs); margin-left: 4px; }
  .tree-val { color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; }
  .tree-val.kind-string, .tree-val.kind-attribute { color: var(--syntax-string); }
  .tree-val.kind-number { color: var(--syntax-number); }
  .tree-val.kind-boolean, .tree-val.kind-null { color: var(--syntax-atom); font-weight: 500; }
  .tree-link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--action-primary);
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }
  .tree-error { margin: 16px; color: var(--text-danger); font-size: var(--text-sm); }
  .tree-empty { margin: 16px; color: var(--text-secondary); font-size: var(--text-sm); }
  .tree-selection {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: none;
    padding: 6px 12px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    font-size: var(--text-xs);
  }
  .tree-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
    color: var(--text-primary);
  }
  .tree-selection-actions { display: flex; gap: 6px; flex: none; }
</style>
