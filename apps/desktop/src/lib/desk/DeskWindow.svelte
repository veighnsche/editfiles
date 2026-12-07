<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { Bounds, DeskWin } from "./types";
  import { docs, minimizeWindow, closeWindow, toggleMaximize, updateWindowBounds, focusWindow, takeFit } from "./state";
  import { openMenu, type MenuItem } from "./menu";
  import { titleBarLayout, type DeskMode, type MenuId } from "./layout";
  import { openHelp } from "./ui";
  import { downloadOriginal } from "./files";
  import { editMenuItems } from "./editMenu";
  import { editedDocs } from "./edited";
  import { runDocCommand as runCommand, type DocCommand } from "./commands";
  import { ACTIONS, PLACES, workspaceName } from "../vocabulary";
  import { capabilitiesFor, TOOL_IDS, TOOL_LABELS } from "../workspaces/capabilities";
  import { transformMenu } from "../workspaces/transforms";
  import { fileMenuItems, renameFile, showInfo } from "./fileActions";
  import PageView from "./PageView.svelte";
  import { docIcon, pageIcon } from "./labels";
  import PdfView from "./PdfWorkspace.svelte";
  import TextView from "./TextView.svelte";
  import TableView from "./TableView.svelte";
  import ImageView from "./ImageView.svelte";
  import DocumentView from "./DocumentView.svelte";
  import ArchiveView from "./ArchiveView.svelte";
  import MediaView from "./MediaView.svelte";
  import FontView from "./FontView.svelte";

  export let win: DeskWin;
  export let active = false;
  export let deskW = 1024;
  export let deskH = 768;
  /** The desk mode (layout.ts). Outside wide, every window is drawn filling the desk. */
  export let mode: DeskMode = "wide";
  /** Another window is on top in compact or phone mode: stay mounted, but hidden and inert. */
  export let covered = false;

  let x = win.bounds.x;
  let y = win.bounds.y;
  let w = win.bounds.w;
  let h = win.bounds.h;
  let dragging = false;
  let resizing = false;
  let startX = 0;
  let startY = 0;
  let startBounds: Bounds = { ...win.bounds };
  let moved = false;

  $: x = win.bounds.x;
  $: y = win.bounds.y;
  $: w = win.bounds.w;
  $: h = win.bounds.h;
  $: doc = $docs.find((item) => item.id === win.docId);
  $: workspaceLabel = win.kind === "page" ? win.title : workspaceName(doc?.kind);
  $: caps = doc ? capabilitiesFor(doc.kind, doc.ext) : null;
  $: tools = doc ? TOOL_IDS[doc.kind] ?? [] : [];
  $: transforms = caps?.transforms ?? [];
  $: helpTopic = win.kind === "page" ? win.page ?? null : doc?.kind ?? null;
  $: iconName = win.kind === "page" ? pageIcon(win.page) : docIcon(doc?.kind, doc?.ext);
  $: filled = mode !== "wide";
  /** Fixed in place: no drag, resize, snap or arrow-key move. */
  $: pinned = filled || win.maximized;
  $: menuIds = [
    "edit",
    ...(transforms.length ? ["transform"] : []),
    "view",
    ...(tools.length ? ["tools"] : []),
  ] as MenuId[];
  $: effW = pinned ? deskW : w;
  $: layout = titleBarLayout(effW, menuIds, mode, win.kind === "page");
  $: dot = win.title.lastIndexOf(".");
  $: stem = win.kind === "doc" && dot > 0 ? win.title.slice(0, dot) : win.title;
  $: ext = win.kind === "doc" && dot > 0 ? win.title.slice(dot) : "";
  $: frameStyle = filled
    ? `left:0;top:0;width:100%;height:100%;z-index:${win.z}`
    : `left:${x}px;top:${y}px;width:${w}px;height:${h}px;z-index:${win.z}`;

  function bounds(): Bounds {
    return { x, y, w, h };
  }

  function onHeaderPointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("button, input, textarea, select, a, [contenteditable]")) return;
    focusWindow(win.id);
    if (pinned) return;
    event.preventDefault();
    dragging = true;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
    startBounds = bounds();
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  function onHeaderPointerMove(event: PointerEvent) {
    if (!dragging) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
    x = Math.min(Math.max(0, startBounds.x + dx), Math.max(0, deskW - 120));
    y = Math.min(Math.max(0, startBounds.y + dy), Math.max(0, deskH - 40));
  }

  function onHeaderPointerUp(event: PointerEvent) {
    if (!dragging || pinned) {
      dragging = false;
      return;
    }
    dragging = false;
    if (!moved) return;
    const pointerX = event.clientX;
    const pointerY = event.clientY;
    if (pointerX < 18) {
      updateWindowBounds(win.id, { x: 0, y: 0, w: Math.floor(deskW / 2), h: deskH });
    } else if (pointerX > deskW - 18) {
      updateWindowBounds(win.id, { x: Math.ceil(deskW / 2), y: 0, w: Math.floor(deskW / 2), h: deskH });
    } else if (pointerY < 8) {
      toggleMaximize(win.id, deskW, deskH);
    } else {
      updateWindowBounds(win.id, bounds());
    }
  }

  function onResizeStart(event: PointerEvent, direction: string) {
    if (event.button !== 0 || pinned) return;
    event.preventDefault();
    event.stopPropagation();
    focusWindow(win.id);
    resizing = true;
    startX = event.clientX;
    startY = event.clientY;
    startBounds = bounds();
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    const handle = event.currentTarget as HTMLElement;
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      let next = { ...startBounds };
      if (direction.includes("e")) next.w = Math.max(360, startBounds.w + dx);
      if (direction.includes("s")) next.h = Math.max(280, startBounds.h + dy);
      if (direction.includes("w")) {
        next.w = Math.max(360, startBounds.w - dx);
        next.x = startBounds.x + startBounds.w - next.w;
      }
      if (direction.includes("n")) {
        next.h = Math.max(280, startBounds.h - dy);
        next.y = startBounds.y + startBounds.h - next.h;
      }
      x = next.x;
      y = next.y;
      w = next.w;
      h = next.h;
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      resizing = false;
      updateWindowBounds(win.id, bounds());
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  }

  function onHeaderKeydown(event: KeyboardEvent) {
    if (event.target !== event.currentTarget) return;
    if (pinned) return;
    const directions = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    if (!directions.includes(event.key)) return;
    event.preventDefault();
    const next = { ...bounds() };
    if (event.shiftKey) {
      if (event.key === "ArrowLeft") next.w = Math.max(360, next.w - 24);
      if (event.key === "ArrowRight") next.w += 24;
      if (event.key === "ArrowUp") next.h = Math.max(280, next.h - 24);
      if (event.key === "ArrowDown") next.h += 24;
    } else {
      if (event.key === "ArrowLeft") next.x = Math.max(0, next.x - 24);
      if (event.key === "ArrowRight") next.x = Math.min(Math.max(0, deskW - next.w), next.x + 24);
      if (event.key === "ArrowUp") next.y = Math.max(0, next.y - 24);
      if (event.key === "ArrowDown") next.y = Math.min(Math.max(0, deskH - next.h), next.y + 24);
    }
    x = next.x;
    y = next.y;
    w = next.w;
    h = next.h;
    updateWindowBounds(win.id, next);
  }

  function below(event: MouseEvent): [number, number] {
    event.stopPropagation();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    return [rect.left, rect.bottom + 4];
  }

  // ---- Menus (docs/VISUAL_AUDIT.md 2.11 §4). Each builder returns rows; the openers show them. ----

  /** File: Save · Download · Download Original · Export… · Print… · — · Rename… · Revert · Get Info · — · Close Window. */
  function fileItems(): MenuItem[] {
    const edited = Boolean(doc && $editedDocs.has(doc.id));
    const command = (name: DocCommand) => () => runDocCommand(name);
    return [
      ...(doc
        ? [
            { label: ACTIONS.save, icon: "save", shortcut: "⌘S", action: command("save") },
            { label: ACTIONS.download, icon: "download", action: command("download") },
            ...(edited ? [{ label: ACTIONS.downloadOriginal, action: () => doc && downloadOriginal(doc) }] : []),
            ...(caps?.export ? [{ label: ACTIONS.export, icon: "export", action: command("export") }] : []),
            ...(doc.kind === "pdf" ? [{ label: ACTIONS.print, icon: "print", shortcut: "⌘P", action: command("print") }] : []),
            { separator: true },
            { label: ACTIONS.rename, icon: "tag", disabled: doc.source === "sample", action: () => doc && renameFile(doc) },
            ...(edited ? [{ label: ACTIONS.revert, action: command("revert") }] : []),
            { label: ACTIONS.getInfo, icon: "info", action: () => doc && showInfo(doc) },
            { separator: true },
          ]
        : []),
      { label: ACTIONS.closeWindow, icon: "close", shortcut: "Alt W", action: () => closeWindow(win.id) },
    ];
  }

  /** The last control in the body that had focus: a click on a menu button moves focus to the header. */
  let lastBodyFocus: HTMLElement | null = null;
  function onBodyFocusIn(event: FocusEvent) {
    if (event.target instanceof HTMLElement) lastBodyFocus = event.target;
  }

  /** Edit: the browser's own editing commands on whatever had focus in this window, then Find…. */
  function editItems(): MenuItem[] {
    const body = document.querySelector(`[data-win-id="${win.id}"] .desk-window-body`);
    const active = document.activeElement instanceof HTMLElement && body?.contains(document.activeElement) ? document.activeElement : null;
    const remembered = lastBodyFocus?.isConnected && body?.contains(lastBodyFocus) ? lastBodyFocus : null;
    const focused = active ?? remembered;
    const find: MenuItem[] = doc?.kind === "pdf" || doc?.kind === "table" || doc?.kind === "text"
      ? [{ label: ACTIONS.find, icon: "search", shortcut: "⌘F", action: () => runDocCommand("find") }]
      : [];
    if (focused) return editMenuItems(focused, { tail: find });
    return [
      { label: ACTIONS.undo, icon: "undo", shortcut: "⌘Z", disabled: true, action: () => {} },
      { label: ACTIONS.redo, icon: "redo", shortcut: "⇧⌘Z", disabled: true, action: () => {} },
      ...(find.length ? [{ separator: true }, ...find] : []),
    ];
  }

  function runDocCommand(name: DocCommand) {
    if (doc) void runCommand(doc, name);
  }

  function viewAction(action: "fit" | "actual" | "in" | "out" | "pages") {
    window.dispatchEvent(new CustomEvent("desk:view", { detail: { winId: win.id, docId: doc?.id, action } }));
  }

  /** View: the zoom commands this window supports, in one group. Maximize lives on the title bar. */
  function viewItems(): MenuItem[] {
    const image = doc?.kind === "image";
    const pdf = doc?.kind === "pdf";
    const rows: MenuItem[] = [
      ...(image ? [{ label: "Actual Size", action: () => viewAction("actual") }] : []),
      ...(image || pdf ? [{ label: "Zoom to Fit", icon: "fit", action: () => viewAction("fit") }] : []),
      ...(pdf
        ? [
            { label: "Zoom In", icon: "zoom", action: () => viewAction("in") },
            { label: "Zoom Out", icon: "magnifying-glass-minus", action: () => viewAction("out") },
            { separator: true },
            { label: "Pages", icon: "list", action: () => viewAction("pages") },
          ]
        : []),
    ];
    if (rows.length) return rows;
    return [
      { label: "Zoom to Fit", icon: "fit", disabled: true, action: () => {} },
      { label: "Zoom In", icon: "zoom", disabled: true, action: () => {} },
      { label: "Zoom Out", icon: "magnifying-glass-minus", disabled: true, action: () => {} },
    ];
  }

  /** Tools, grouped by job; "|" marks a separator. Icons only where the glyph means the command. */
  const TOOL_LAYOUT: Record<string, string[]> = {
    pdf: ["rotate-left", "rotate-right", "|", "insert-pages", "extract-page", "split", "compress", "|", "delete-pages"],
    image: ["rotate-left", "rotate-right", "flip-horizontal", "flip-vertical", "|", "resize", "crop", "|", "compress", "strip-metadata"],
    archive: ["extract", "extract-to"],
  };
  const TOOL_ICON: Record<string, string> = {
    "rotate-left": "arrow-counter-clockwise",
    "rotate-right": "rotate",
    "flip-horizontal": "flip-horizontal",
    "flip-vertical": "flip-vertical",
    "insert-pages": "file-plus",
    split: "split",
    compress: "compress",
    resize: "resize",
    crop: "crop",
    "delete-pages": "trash",
    extract: "box-arrow-up",
  };
  const TOOL_LABEL_OVERRIDES: Record<string, string> = { extract: "Extract All", "extract-to": "Extract To…" };

  function toolsItems(): MenuItem[] {
    const order = [...(TOOL_LAYOUT[doc?.kind ?? ""] ?? []), ...tools.filter((id) => !(TOOL_LAYOUT[doc?.kind ?? ""] ?? []).includes(id))];
    const rows: MenuItem[] = [];
    for (const id of order) {
      if (id === "|") {
        if (rows.length && !rows[rows.length - 1].separator) rows.push({ separator: true });
        continue;
      }
      if (!tools.includes(id)) continue;
      rows.push({
        label: TOOL_LABEL_OVERRIDES[id] ?? TOOL_LABELS[id] ?? id,
        icon: TOOL_ICON[id],
        danger: id === "delete-pages",
        action: () => runDocCommand(`tool:${id}`),
      });
    }
    if (rows[rows.length - 1]?.separator) rows.pop();
    return rows;
  }

  /** Transform: the spreadsheet and text clean-ups and conversions. Rows carry no icons (2.11 R3). */
  function transformItems(): MenuItem[] {
    return transformMenu<MenuItem>(
      doc?.kind,
      (def) => ({ label: def.label, action: () => runDocCommand(`transform:${def.id}`) }),
      () => ({ separator: true }),
      doc?.ext ?? "",
    );
  }

  const MENU_LABELS: Record<MenuId, string> = { edit: "Edit", transform: PLACES.transform, view: "View", tools: "Tools" };
  const BUILDERS: Record<MenuId, () => MenuItem[]> = {
    edit: editItems,
    transform: transformItems,
    view: viewItems,
    tools: toolsItems,
  };

  function show(event: MouseEvent, items: MenuItem[]) {
    const [left, top] = below(event);
    openMenu(left, top, items);
  }

  /** "⋯": the menus that don't fit, as submenus, then help and (on a phone) Minimize. */
  function moreItems(): MenuItem[] {
    const rows: MenuItem[] = layout.overflow.map((id) => ({ label: MENU_LABELS[id], items: BUILDERS[id]() }));
    const tail: MenuItem[] = [
      ...(!layout.helpInline ? [{ label: `${workspaceLabel} Help`, icon: "help", shortcut: "?", action: () => openHelp(helpTopic) }] : []),
      ...(mode === "phone" ? [{ label: "Minimize", icon: "minus", shortcut: "Alt M", action: () => minimizeWindow(win.id) }] : []),
    ];
    if (rows.length && tail.length) rows.push({ separator: true });
    return [...rows, ...tail];
  }

  /** The document name opens the same file menu as its icon and its row in Files, without Open. */
  function nameMenu(event: MouseEvent) {
    if (doc) show(event, fileMenuItems(doc, { open: false }));
  }

  /** Page windows fit their height to their content once, when they open (2.10). */
  onMount(() => {
    if (win.kind !== "page" || !takeFit(win.id)) return;
    void tick().then(() => requestAnimationFrame(() => {
      if (filled || win.maximized) return;
      const page = document.querySelector<HTMLElement>(`[data-win-id="${win.id}"] .desk-window-body > .desk-page`);
      if (!page) return;
      const flex = page.style.flex;
      page.style.flex = "none";
      const content = page.scrollHeight;
      page.style.flex = flex;
      const header = 45;
      const next = Math.min(h, Math.max(240, content + header + 2), Math.max(240, deskH - y - 16));
      if (next < h - 4) updateWindowBounds(win.id, { x, y, w, h: next });
    }));
  });
</script>

<section
  class="desk-window"
  class:active
  class:maximized={win.maximized}
  class:filled
  class:covered
  class:dragging
  class:resizing
  style={frameStyle}
  data-win-id={win.id}
  data-doc-id={win.docId}
  aria-label={`${win.title} window`}
  aria-hidden={covered ? "true" : undefined}
  inert={covered}
  onpointerdown={() => focusWindow(win.id)}
  onfocusin={() => { if (!active) focusWindow(win.id); }}
>
  <header
    class="desk-shell"
    role="toolbar"
    tabindex="0"
    aria-label="Window"
    title={pinned ? undefined : "Arrow keys move this window; Shift plus arrow resizes it"}
    aria-keyshortcuts={pinned ? undefined : "ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown"}
    onkeydown={onHeaderKeydown}
    onpointerdown={onHeaderPointerDown}
    onpointermove={onHeaderPointerMove}
    onpointerup={onHeaderPointerUp}
    onpointercancel={onHeaderPointerUp}
    ondblclick={() => { if (!filled) toggleMaximize(win.id, deskW, deskH); }}
  >
    <nav class="desk-tabs" aria-label="Menus">
      {#if layout.showLabel}
        <span class="desk-title">{workspaceLabel}</span>
      {/if}
      {#if win.kind === "doc"}
        <button type="button" class="desk-tab" aria-haspopup="menu" onclick={(event) => show(event, fileItems())}>File</button>
        {#each layout.inline as id (id)}
          <button type="button" class="desk-tab" aria-haspopup="menu" onclick={(event) => show(event, BUILDERS[id]())}>{MENU_LABELS[id]}</button>
        {/each}
      {/if}
      {#if layout.more}
        <button type="button" class="desk-tab desk-more" aria-haspopup="menu" aria-label="More menus" title="More menus" onclick={(event) => show(event, moreItems())}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-dots-three"></use></svg>
        </button>
      {/if}
    </nav>

    {#if win.kind === "doc"}
      <button type="button" class="desk-docname" aria-haspopup="menu" title="File options" onclick={nameMenu}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={`#i-${iconName}`}></use></svg>
        <span class="stem">{stem}</span>{#if ext}<span class="ext">{ext}</span>{/if}
        {#if doc && $editedDocs.has(doc.id)}<span class="desk-edited">Edited</span>{/if}
        {#if doc?.source === "sample" && layout.showExample}<span class="desk-sample">Example</span>{/if}
        <svg aria-hidden="true" class="ico desk-docname-chevron" viewBox="0 0 256 256"><use href="#i-chevron"></use></svg>
      </button>
    {/if}

    <div class="desk-shell-actions">
      {#if layout.helpInline}
        <button type="button" class="desk-iconbtn desk-help" title="Help" aria-label="Help" onclick={() => openHelp(helpTopic)}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-help"></use></svg>
        </button>
      {/if}
    </div>

    <div class="desk-controls">
      {#if layout.controls.includes("min")}
        <button type="button" aria-label="Minimize" title="Minimize" onclick={(e) => { e.stopPropagation(); minimizeWindow(win.id); }}>
          <svg aria-hidden="true" viewBox="0 0 10 10"><path d="M2 5h6"/></svg>
        </button>
      {/if}
      {#if layout.controls.includes("max")}
        <button type="button" aria-label={win.maximized ? "Restore" : "Maximize"} title={win.maximized ? "Restore" : "Maximize"} onclick={(e) => { e.stopPropagation(); toggleMaximize(win.id, deskW, deskH); }}>
          {#if win.maximized}
            <svg aria-hidden="true" viewBox="0 0 10 10"><rect x="1.5" y="3.5" width="5" height="5"/><path d="M3.5 3.5V1.5h5v5h-2"/></svg>
          {:else}
            <svg aria-hidden="true" viewBox="0 0 10 10"><rect x="2" y="2" width="6" height="6"/></svg>
          {/if}
        </button>
      {/if}
      <button type="button" class="close" aria-label="Close" title="Close" onclick={(e) => { e.stopPropagation(); closeWindow(win.id); }}>
        <svg aria-hidden="true" viewBox="0 0 10 10"><path d="M2 2l6 6M8 2l-6 6"/></svg>
      </button>
    </div>
  </header>

  <div class="desk-window-body" onfocusin={onBodyFocusIn}>
    {#if win.kind === "page"}
      <PageView {win} />
    {:else if doc?.kind === "pdf"}
      <PdfView {win} {doc} />
    {:else if doc?.kind === "table"}
      <TableView {doc} />
    {:else if doc?.kind === "image"}
      <ImageView {doc} />
    {:else if doc?.kind === "text"}
      <TextView {doc} />
    {:else if doc?.kind === "document"}
      <DocumentView {doc} />
    {:else if doc?.kind === "archive"}
      <ArchiveView {doc} />
    {:else if doc?.kind === "media"}
      <MediaView {doc} />
    {:else if doc?.kind === "font"}
      <FontView {doc} />
    {:else}
      <div class="desk-page"><p class="desk-empty">This file is no longer available.</p></div>
    {/if}
  </div>

  {#if !pinned}
    <div class="desk-resize n" role="separator" aria-label="Resize n" onpointerdown={(event) => onResizeStart(event, "n")}></div>
    <div class="desk-resize s" role="separator" aria-label="Resize s" onpointerdown={(event) => onResizeStart(event, "s")}></div>
    <div class="desk-resize e" role="separator" aria-label="Resize e" onpointerdown={(event) => onResizeStart(event, "e")}></div>
    <div class="desk-resize w" role="separator" aria-label="Resize w" onpointerdown={(event) => onResizeStart(event, "w")}></div>
    <div class="desk-resize ne" role="separator" aria-label="Resize ne" onpointerdown={(event) => onResizeStart(event, "ne")}></div>
    <div class="desk-resize nw" role="separator" aria-label="Resize nw" onpointerdown={(event) => onResizeStart(event, "nw")}></div>
    <div class="desk-resize se" role="separator" aria-label="Resize se" onpointerdown={(event) => onResizeStart(event, "se")}></div>
    <div class="desk-resize sw" role="separator" aria-label="Resize sw" onpointerdown={(event) => onResizeStart(event, "sw")}></div>
  {/if}
</section>
