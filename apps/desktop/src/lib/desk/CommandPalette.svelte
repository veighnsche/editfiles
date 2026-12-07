<script lang="ts">
  import { get } from "svelte/store";
  import { tick } from "svelte";
  import type { CommandItem } from "./types";
  import { commandOpen } from "./ui";

  export let items: CommandItem[] = [];

  let query = "";
  let active = 0;
  let inputEl: HTMLInputElement | undefined;
  let panelEl: HTMLDivElement | undefined;
  let previousFocus: HTMLElement | null = null;

  $: filtered = items.filter((item) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return `${item.label} ${item.hint ?? ""}`.toLowerCase().includes(needle);
  });
  $: if (active >= filtered.length) active = Math.max(0, filtered.length - 1);

  $: if ($commandOpen) {
    query = "";
    active = 0;
    const activeElement = document.activeElement;
    previousFocus =
      activeElement instanceof HTMLElement && activeElement !== document.body
        ? activeElement
        : null;
    tick().then(() => inputEl?.focus());
  }

  function close(restoreFocus = true) {
    commandOpen.set(false);
    if (!restoreFocus) return;
    tick().then(() => {
      const target =
        previousFocus?.isConnected ? previousFocus : document.getElementById("desk-active");
      target?.focus();
    });
  }

  function run(item: CommandItem) {
    close(false);
    item.run();
  }

  function trapTab(event: KeyboardEvent) {
    if (event.key !== "Tab" || !panelEl) return;
    const items = [...panelEl.querySelectorAll<HTMLElement>(".desk-command-item")];
    const focusables = [inputEl, ...items].filter((item): item is HTMLElement => !!item);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const current = document.activeElement;
    if (event.shiftKey && (current === first || !panelEl.contains(current))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filtered.length) active = (active + 1) % filtered.length;
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filtered.length) active = (active - 1 + filtered.length) % filtered.length;
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const item = filtered[active];
      if (item) run(item);
    }
  }
</script>

{#if $commandOpen}
  <div
    class="desk-command-scrim"
    role="presentation"
    onclick={(event) => { if (event.target === event.currentTarget) close(); }}
  >
    <div class="desk-command" bind:this={panelEl} role="dialog" aria-modal="true" aria-label="Command palette" tabindex="-1" onkeydown={trapTab}>
      <input
        bind:this={inputEl}
        bind:value={query}
        class="desk-command-input"
        placeholder="Type a command…"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls="desk-command-list"
        aria-activedescendant={filtered[active] ? `desk-command-${active}` : undefined}
        aria-label="Search commands"
        spellcheck="false"
        onkeydown={onKeydown}
      />
      <div class="desk-command-list" id="desk-command-list" role="listbox" aria-label="Commands">
        {#each filtered as item, index (item.label)}
          <button
            type="button"
            class="desk-command-item"
            class:active={index === active}
            id={`desk-command-${index}`}
            role="option"
            aria-selected={index === active}
            onpointerenter={() => (active = index)}
            onclick={() => run(item)}
          >
            {#if item.icon}
              <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href={`#i-${item.icon}`}></use></svg>
            {:else}
              <span class="desk-command-spacer"></span>
            {/if}
            <span class="desk-command-label">{item.label}</span>
            {#if item.hint}<kbd>{item.hint}</kbd>{/if}
          </button>
        {:else}
          <p class="desk-command-empty">No matching command.</p>
        {/each}
      </div>
      <footer class="desk-command-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> choose</span>
        <span><kbd>Enter</kbd> run</span>
        <span><kbd>Esc</kbd> close</span>
      </footer>
    </div>
  </div>
{/if}

<style>
  .desk-command-scrim {
    position: fixed;
    inset: 0;
    z-index: 260;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: 12vh 16px 16px;
    background: color-mix(in srgb, var(--scrim) 88%, transparent);
  }
  .desk-command {
    width: min(560px, 100%);
    overflow: hidden;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-dialog);
    background: var(--bg-surface);
    color: var(--text-primary);
    box-shadow: var(--shadow-float);
  }
  .desk-command-input {
    width: 100%;
    height: 48px;
    padding: 0 16px;
    border: 0;
    border-bottom: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-primary);
    font: 400 var(--text-base) var(--font-ui);
    outline: none;
  }
  /* The input has no outline; mark keyboard focus with the field's bottom rule instead. */
  .desk-command-input:focus-visible {
    border-bottom-color: var(--focus-ring);
    box-shadow: inset 0 -1px 0 var(--focus-ring);
  }
  .desk-command-list {
    max-height: min(360px, 50vh);
    overflow: auto;
    padding: 5px;
  }
  .desk-command-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 36px;
    padding: 0 9px;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-primary);
    font-size: var(--text-sm);
    text-align: left;
    cursor: pointer;
  }
  .desk-command-item.active { background: var(--selection-bg); }
  .desk-command-item .ico { width: 17px; height: 17px; color: var(--text-secondary); }
  .desk-command-spacer { width: 17px; flex: none; }
  .desk-command-label { flex: 1; min-width: 0; }
  .desk-command-item kbd {
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-2xs);
  }
  .desk-command-empty { padding: 18px 12px; color: var(--text-secondary); font-size: var(--text-sm); }
  .desk-command-foot {
    display: flex;
    gap: 16px;
    padding: 8px 14px;
    border-top: 1px solid var(--border-subtle);
    color: var(--text-secondary);
    font-size: var(--text-2xs);
  }
  .desk-command-foot kbd {
    display: inline-block;
    margin-right: 3px;
    padding: 0 4px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    font: inherit;
    font-size: var(--text-2xs);
  }
  @media (max-width: 560px), (pointer: coarse) {
    .desk-command-foot { display: none; }
  }
</style>
