<script lang="ts">
  import { onMount, tick } from "svelte";
  import { contextMenu, closeMenu } from "./menu";

  let menuEl: HTMLDivElement | undefined;
  let left = 0;
  let top = 0;

  function clamp() {
    if (!menuEl || !$contextMenu) return;
    const rect = menuEl.getBoundingClientRect();
    left = Math.min($contextMenu.x, window.innerWidth - rect.width - 8);
    top = Math.min($contextMenu.y, window.innerHeight - rect.height - 8);
  }

  function run(index: number) {
    const item = $contextMenu?.items[index];
    if (!item || item.disabled || item.separator) return;
    closeMenu(true);
    item.action?.();
  }

  function onPointerDown(event: PointerEvent) {
    if (!menuEl) return;
    if (!(event.target instanceof Node) || !menuEl.contains(event.target)) closeMenu();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!$contextMenu) return;
    const buttons = [...(menuEl?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      buttons[(current + 1 + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      buttons[(current - 1 + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "Enter" && current >= 0) {
      event.preventDefault();
      buttons[current].click();
    }
  }

  $: if ($contextMenu) {
    left = $contextMenu.x;
    top = $contextMenu.y;
    tick().then(clamp);
  }

  $: if ($contextMenu) {
    tick().then(() => menuEl?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
  }

  onMount(() => {
    const close = () => closeMenu();
    window.addEventListener("scroll", close, true);
    return () => window.removeEventListener("scroll", close, true);
  });
</script>

<svelte:window
  onpointerdown={onPointerDown}
  onresize={() => closeMenu()}
  onblur={() => closeMenu()}
  onkeydown={onKeyDown}
/>

{#if $contextMenu}
  <div class="desk-context-menu" bind:this={menuEl} role="menu" aria-label="Context menu" style={`left:${left}px;top:${top}px`}>
    {#each $contextMenu.items as item, index}
      {#if item.separator}
        <div class="desk-context-sep" role="separator"></div>
      {:else}
        <button type="button" role="menuitem" class:disabled={item.disabled} class:danger={item.danger} disabled={item.disabled} onclick={() => run(index)}>
          {#if item.icon}
            <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href={`#i-${item.icon}`}></use></svg>
          {:else}
            <span class="desk-context-spacer"></span>
          {/if}
          <span>{item.label}</span>
          {#if item.shortcut}<kbd>{item.shortcut}</kbd>{/if}
        </button>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .desk-context-menu {
    position: fixed;
    z-index: 300;
    min-width: 208px;
    padding: 4px;
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    background: var(--bg-surface);
    box-shadow: var(--shadow-float);
  }
  .desk-context-menu button {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    height: 32px;
    padding: 0 9px;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: var(--text-primary);
    font-size: 13px;
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
  }
  .desk-context-menu button:hover { background: var(--bg-hover); }
  .desk-context-menu button.danger { color: var(--color-red-600); }
  .desk-context-menu button:disabled { color: var(--text-secondary); pointer-events: none; }
  .desk-context-menu .ico { width: 16px; height: 16px; color: var(--text-secondary); }
  .desk-context-menu kbd { margin-left: auto; color: var(--text-secondary); font: inherit; font-size: 11px; }
  .desk-context-spacer { width: 16px; flex: none; }
  .desk-context-sep { height: 1px; margin: 4px 6px; background: var(--border-subtle); }
</style>
