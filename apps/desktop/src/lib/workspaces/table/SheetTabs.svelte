<script lang="ts">
  // A workbook's sheets as spreadsheet-style tabs on the grid's bottom edge
  // (docs/VISUAL_AUDIT.md 2.16). The selected tab is the selection wash (2.12). When the tabs
  // don't fit, the strip scrolls and a picker at its end lists every sheet.
  import { tick } from "svelte";
  import type { WorkspaceMenuItem } from "../contracts";

  export let sheets: { name: string }[] = [];
  export let active = 0;
  export let onSelect: (index: number) => void = () => {};
  /** Opens the picker's menu; without it the strip only scrolls. */
  export let showMenu: ((x: number, y: number, items: WorkspaceMenuItem[]) => void) | undefined = undefined;

  let strip: HTMLDivElement | undefined;
  let overflowing = false;

  function measure() {
    overflowing = !!strip && strip.scrollWidth > strip.clientWidth + 1;
  }

  /** Watch the strip's size, so the picker shows only while some tabs are out of view. */
  function observe(node: HTMLDivElement) {
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return { destroy: () => observer.disconnect() };
  }

  $: if (sheets) void tick().then(measure);
  $: revealActive(active, strip);

  async function revealActive(_index: number, node: HTMLDivElement | undefined) {
    await tick();
    node?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  async function keydown(event: KeyboardEvent, index: number) {
    const count = sheets.length;
    const next =
      event.key === "ArrowRight" ? (index + 1) % count
      : event.key === "ArrowLeft" ? (index - 1 + count) % count
      : event.key === "Home" ? 0
      : event.key === "End" ? count - 1
      : -1;
    if (next < 0) return;
    event.preventDefault();
    onSelect(next);
    await tick();
    strip?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  }

  function openPicker(event: MouseEvent) {
    if (!showMenu) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    showMenu(rect.left, rect.top, sheets.map((sheet, index) => ({
      label: sheet.name,
      icon: index === active ? "check" : undefined,
      action: () => onSelect(index),
    })));
  }
</script>

{#if sheets.length > 1}
  <div class="sheet-tabs">
    <div class="sheet-strip" role="tablist" aria-label="Sheets" bind:this={strip} use:observe onscroll={measure}>
      {#each sheets as sheet, index}
        <button
          type="button"
          role="tab"
          class="sheet-tab"
          aria-selected={index === active}
          tabindex={index === active ? 0 : -1}
          title={sheet.name}
          onclick={() => onSelect(index)}
          onkeydown={(event) => void keydown(event, index)}
        >{sheet.name}</button>
      {/each}
    </div>
    {#if overflowing && showMenu}
      <button
        type="button"
        class="sheet-tab sheet-picker"
        aria-haspopup="menu"
        aria-label={`All sheets (${sheets.length})`}
        title="All sheets"
        onclick={openPicker}
      >
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-chevron"></use></svg>
      </button>
    {/if}
  </div>
{/if}

<style>
  .sheet-tabs {
    display: flex;
    align-items: flex-start;
    gap: 2px;
    flex: none;
    min-width: 0;
  }
  .sheet-strip {
    display: flex;
    gap: 2px;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .sheet-strip::-webkit-scrollbar { display: none; }
  .sheet-tab {
    display: inline-flex;
    align-items: center;
    flex: none;
    max-width: 200px;
    height: var(--control-sm);
    padding: 0 12px;
    /* Only the selected tab is drawn as a tab; the others are quiet labels (2.12, 2.16). */
    border: 1px solid transparent;
    border-top: 0;
    border-radius: 0 0 var(--radius-control) var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-xs);
    font-weight: 400;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .sheet-tab:hover { color: var(--text-primary); background: var(--bg-subtle); }
  .sheet-tab[aria-selected="true"] {
    border-color: var(--border-subtle);
    background: var(--selection-bg);
    color: var(--selection-text);
    font-weight: 500;
  }
  .sheet-tab:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .sheet-picker { flex: none; padding: 0; width: var(--control-sm); justify-content: center; }
  .sheet-picker .ico { width: 16px; height: 16px; transform: rotate(90deg); }
</style>
