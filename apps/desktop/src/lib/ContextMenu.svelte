<script lang="ts">
  import { onMount, tick } from "svelte";
  import { contextMenu, closeMenu, type MenuItem } from "./menu";

  // Menus (docs/VISUAL_AUDIT.md 2.11): 28px rows (32px for a coarse pointer), an icon
  // column only when some row has an icon or a check, one level of submenus. A fine
  // pointer on a wide screen opens a submenu as a flyout; touch and narrow screens
  // replace the panel with the submenu and a Back row. Printable keys jump to a row.

  type Panel = { title: string; items: MenuItem[] };
  type Flyout = { index: number; items: MenuItem[]; left: number; top: number };

  let menuEl: HTMLDivElement | undefined;
  let subEl: HTMLDivElement | undefined;
  let left = 0;
  let top = 0;
  /** Drill-down submenus, deepest last. */
  let stack: Panel[] = [];
  let flyout: Flyout | null = null;
  let hoverTimer: number | undefined;
  let typed = "";
  let typedTimer: number | undefined;

  $: rootItems = $contextMenu?.items ?? [];
  $: panel = stack.length ? stack[stack.length - 1] : null;
  $: items = panel ? panel.items : rootItems;
  $: noIcons = !items.some((item) => item.icon || item.checked);
  $: subNoIcons = !flyout?.items.some((item) => item.icon || item.checked);

  function drillDown(): boolean {
    if (typeof window === "undefined") return false;
    return window.innerWidth < 560 || window.matchMedia?.("(pointer: coarse)").matches;
  }

  function clamp() {
    if (!menuEl || !$contextMenu) return;
    const rect = menuEl.getBoundingClientRect();
    left = Math.max(8, Math.min($contextMenu.x, window.innerWidth - rect.width - 8));
    top = Math.max(8, Math.min($contextMenu.y, window.innerHeight - rect.height - 8));
  }

  function focusFirst(container: HTMLElement | undefined) {
    container?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }

  function rowButtons(container: HTMLElement | undefined): HTMLButtonElement[] {
    return [...(container?.querySelectorAll<HTMLButtonElement>(":scope > button:not(:disabled)") ?? [])];
  }

  async function openSub(index: number, row: HTMLElement | null, focus: boolean) {
    const item = items[index];
    if (!item?.items?.length) return;
    clearTimeout(hoverTimer);
    if (drillDown()) {
      flyout = null;
      stack = [...stack, { title: item.label ?? "", items: item.items }];
      await tick();
      clamp();
      focusFirst(menuEl);
      return;
    }
    if (flyout?.index === index) {
      if (focus) focusFirst(subEl);
      return;
    }
    const rect = row?.getBoundingClientRect();
    flyout = { index, items: item.items, left: rect ? rect.right + 4 : left, top: rect ? rect.top - 5 : top };
    await tick();
    if (subEl && rect) {
      const size = subEl.getBoundingClientRect();
      let x = rect.right + 4;
      if (x + size.width > window.innerWidth - 8) x = Math.max(8, rect.left - size.width - 4);
      const y = Math.max(8, Math.min(rect.top - 5, window.innerHeight - size.height - 8));
      flyout = { ...flyout, left: x, top: y };
    }
    if (focus) focusFirst(subEl);
  }

  function closeSub(focusParent: boolean) {
    const index = flyout?.index;
    flyout = null;
    if (focusParent && index !== undefined) {
      menuEl?.querySelector<HTMLButtonElement>(`:scope > button[data-index="${index}"]`)?.focus();
    }
  }

  async function popPanel() {
    const title = panel?.title;
    stack = stack.slice(0, -1);
    await tick();
    clamp();
    const parent = title
      ? [...rowButtons(menuEl)].find((button) => button.dataset.label === title)
      : undefined;
    (parent ?? menuEl?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus();
  }

  function run(item: MenuItem, index: number, event?: MouseEvent, fromSub = false) {
    if (!item || item.disabled || item.separator) return;
    if (!fromSub && item.items?.length) {
      void openSub(index, (event?.currentTarget as HTMLElement) ?? null, true);
      return;
    }
    closeMenu(true);
    item.action?.();
  }

  function onRowEnter(index: number, event: MouseEvent) {
    if (drillDown()) return;
    clearTimeout(hoverTimer);
    const row = event.currentTarget as HTMLElement;
    const item = items[index];
    if (item?.items?.length && !item.disabled) {
      hoverTimer = window.setTimeout(() => void openSub(index, row, false), 120);
    } else if (flyout) {
      // A short grace period lets the pointer cross other rows on its way to the flyout.
      hoverTimer = window.setTimeout(() => closeSub(false), 300);
    }
  }

  function onPointerDown(event: PointerEvent) {
    if (!menuEl) return;
    const target = event.target;
    if (!(target instanceof Node) || (!menuEl.contains(target) && !subEl?.contains(target))) closeMenu();
  }

  function typeAhead(key: string, container: HTMLElement | undefined) {
    clearTimeout(typedTimer);
    typed += key.toLowerCase();
    typedTimer = window.setTimeout(() => (typed = ""), 500);
    const buttons = rowButtons(container);
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const start = typed.length === 1 ? current + 1 : Math.max(0, current);
    for (let step = 0; step < buttons.length; step += 1) {
      const button = buttons[(start + step) % buttons.length];
      if ((button.dataset.label ?? "").toLowerCase().startsWith(typed)) {
        button.focus();
        return;
      }
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!$contextMenu) return;
    const inSub = !!subEl && subEl.contains(document.activeElement);
    const container = inSub ? subEl : menuEl;
    const buttons = rowButtons(container);
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const focused = current >= 0 ? buttons[current] : null;
    if (event.key === "Escape") {
      event.preventDefault();
      if (inSub) closeSub(true);
      else if (stack.length) void popPanel();
      else closeMenu(true);
    } else if (event.key === "Tab") {
      event.preventDefault();
      closeMenu(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      buttons[(current + 1 + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      buttons[(current - 1 + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      (event.key === "Home" ? buttons[0] : buttons[buttons.length - 1])?.focus();
    } else if (event.key === "ArrowRight" && !inSub && focused?.dataset.sub === "1") {
      event.preventDefault();
      void openSub(Number(focused.dataset.index), focused, true);
    } else if (event.key === "ArrowLeft" && inSub) {
      event.preventDefault();
      closeSub(true);
    } else if ((event.key === "ArrowLeft" || event.key === "Backspace") && stack.length) {
      event.preventDefault();
      void popPanel();
    } else if ((event.key === "Enter" || event.key === " ") && focused) {
      event.preventDefault();
      focused.click();
    } else if (event.key.length === 1 && event.key !== " " && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      typeAhead(event.key, container);
    }
  }

  $: if ($contextMenu) {
    stack = [];
    flyout = null;
    left = $contextMenu.x;
    top = $contextMenu.y;
    tick().then(() => {
      clamp();
      focusFirst(menuEl);
    });
  }

  onMount(() => {
    const close = (event: Event) => {
      // Scrolling inside a long menu must not close it.
      if (event.target instanceof Node && (menuEl?.contains(event.target) || subEl?.contains(event.target))) return;
      closeMenu();
    };
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("scroll", close, true);
      clearTimeout(hoverTimer);
      clearTimeout(typedTimer);
    };
  });
</script>

<svelte:window
  onpointerdown={onPointerDown}
  onresize={() => closeMenu()}
  onblur={() => closeMenu()}
  onkeydown={onKeyDown}
/>

{#snippet row(item: MenuItem, index: number, sub: boolean, hideIcons: boolean)}
  {#if item.separator}
    <div class="desk-context-sep" role="separator"></div>
  {:else}
    <button
      type="button"
      role={item.role === "checkbox" ? "menuitemcheckbox" : item.role === "radio" ? "menuitemradio" : "menuitem"}
      aria-checked={item.role ? !!item.checked : undefined}
      aria-haspopup={!sub && item.items?.length ? "menu" : undefined}
      aria-expanded={!sub && item.items?.length ? flyout?.index === index : undefined}
      class:disabled={item.disabled}
      class:danger={item.danger}
      class:open={!sub && flyout?.index === index}
      disabled={item.disabled}
      data-index={index}
      data-label={item.label}
      data-sub={!sub && item.items?.length ? "1" : undefined}
      onclick={(event) => run(item, index, event, sub)}
      onmouseenter={(event) => { if (!sub) onRowEnter(index, event); else clearTimeout(hoverTimer); }}
    >
      {#if !hideIcons}
        {#if item.checked}
          <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-check"></use></svg>
        {:else if item.icon}
          <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href={`#i-${item.icon}`}></use></svg>
        {:else}
          <span class="desk-context-spacer"></span>
        {/if}
      {/if}
      <span class="desk-context-label">{item.label}</span>
      {#if !sub && item.items?.length}
        <svg class="ico desk-context-more" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-chevron"></use></svg>
      {:else if item.shortcut}
        <kbd>{item.shortcut}</kbd>
      {/if}
    </button>
  {/if}
{/snippet}

{#if $contextMenu}
  <div
    class="desk-context-menu"
    class:no-icons={noIcons && !panel}
    bind:this={menuEl}
    role="menu"
    aria-label={panel ? panel.title : "Context menu"}
    style={`left:${left}px;top:${top}px`}
  >
    {#if panel}
      <button type="button" class="desk-context-back" role="menuitem" onclick={() => void popPanel()}>
        <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-back"></use></svg>
        <span class="desk-context-label">{panel.title}</span>
      </button>
    {/if}
    {#each items as item, index}
      {@render row(item, index, false, noIcons && !panel)}
    {/each}
  </div>
  {#if flyout}
    <div
      class="desk-context-menu desk-context-sub"
      class:no-icons={subNoIcons}
      bind:this={subEl}
      role="menu"
      tabindex="-1"
      aria-label={items[flyout.index]?.label ?? "Submenu"}
      style={`left:${flyout.left}px;top:${flyout.top}px`}
      onmouseenter={() => clearTimeout(hoverTimer)}
    >
      {#each flyout.items as item, index}
        {@render row(item, index, true, subNoIcons)}
      {/each}
    </div>
  {/if}
{/if}

<style>
  .desk-context-menu {
    position: fixed;
    z-index: 300;
    min-width: 208px;
    max-height: calc(100vh - 16px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 4px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
    box-shadow: var(--shadow-float);
  }
  .desk-context-sub { z-index: 301; }
  .desk-context-menu button {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 28px;
    padding: 0 8px;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-sm);
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
  }
  .desk-context-menu button:hover,
  .desk-context-menu button.open,
  .desk-context-menu button:focus-visible { background: var(--bg-hover); }
  /* SHELL-V13 / MEDIA-V34: one focus rule, an inset ring plus the wash, keyboard only. */
  .desk-context-menu button:focus { outline: none; }
  .desk-context-menu button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .desk-context-menu button.danger { color: var(--text-danger); }
  .desk-context-menu button.danger .ico { color: currentColor; }
  .desk-context-menu button:disabled { color: var(--text-secondary); pointer-events: none; }
  .desk-context-menu .ico { width: 16px; height: 16px; flex: none; color: var(--text-secondary); }
  .desk-context-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .desk-context-menu .desk-context-more { width: 12px; height: 12px; margin-left: 16px; }
  .desk-context-menu kbd { margin-left: 16px; color: var(--text-secondary); font: inherit; font-size: var(--text-2xs); }
  .desk-context-menu .desk-context-back { color: var(--text-secondary); }
  .desk-context-spacer { width: 16px; flex: none; }
  .desk-context-sep { height: 1px; margin: 4px 8px; background: var(--border-subtle); }
  @media (pointer: coarse) {
    .desk-context-menu button { height: 32px; }
    .desk-context-sep { margin: 6px 8px; }
  }
</style>
