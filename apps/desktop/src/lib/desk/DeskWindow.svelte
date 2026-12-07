<script lang="ts">
  import type { Bounds, DeskWin } from "./types";
  import { docs, minimizeWindow, closeWindow, toggleMaximize, updateWindowBounds, focusWindow } from "./state";
  import { openMenu } from "./menu";
  import { openHelp } from "./ui";
  import { downloadOriginal } from "./files";
  import { editMenuItems } from "./editMenu";
  import { editedDocs } from "./edited";
  import { runDocCommand as runCommand, type DocCommand } from "./commands";
  import { ACTIONS, PLACES, workspaceName } from "../vocabulary";
  import { capabilitiesFor, TOOL_IDS, TOOL_LABELS } from "../workspaces/capabilities";
  import { transformMenu } from "../workspaces/transforms";
  import type { MenuItem } from "./types";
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

  function bounds(): Bounds {
    return { x, y, w, h };
  }

  function onHeaderPointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("button, input, textarea, select, a, [contenteditable]")) return;
    focusWindow(win.id);
    if (win.maximized) return;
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
    if (!dragging) return;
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
    if (event.button !== 0 || win.maximized) return;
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
    if (win.maximized) return;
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

  /** File: Save · Download · Download original · Export… · Print… · Rename… · Revert · Get info · Close. */
  function fileMenu(event: MouseEvent) {
    const [left, top] = below(event);
    const edited = Boolean(doc && $editedDocs.has(doc.id));
    const command = (name: DocCommand) => () => runDocCommand(name);
    openMenu(left, top, [
      ...(doc
        ? [
            { label: ACTIONS.save, icon: "save", shortcut: "⌘S", action: command("save") },
            { label: ACTIONS.download, icon: "download", action: command("download") },
            ...(edited ? [{ label: ACTIONS.downloadOriginal, icon: "download", action: () => doc && downloadOriginal(doc) }] : []),
            ...(caps?.export ? [{ label: ACTIONS.export, icon: "export", action: command("export") }] : []),
            ...(doc.kind === "pdf" ? [{ label: ACTIONS.print, icon: "print", shortcut: "⌘P", action: command("print") }] : []),
            { separator: true },
            { label: ACTIONS.rename, icon: "tag", disabled: doc.source === "sample", action: () => doc && renameFile(doc) },
            ...(edited ? [{ label: "Revert to original", icon: "undo", action: command("revert") }] : []),
            { label: ACTIONS.getInfo, icon: "info", action: () => doc && showInfo(doc) },
            { separator: true },
          ]
        : []),
      { label: ACTIONS.closeWindow, icon: "close", shortcut: "Alt W", action: () => closeWindow(win.id) },
    ]);
  }

  /** Edit: the browser's own editing commands on whatever has focus in this window. */
  function editMenu(event: MouseEvent) {
    const [left, top] = below(event);
    const body = document.querySelector(`[data-win-id="${win.id}"] .desk-window-body`);
    const focused = document.activeElement instanceof HTMLElement && body?.contains(document.activeElement) ? document.activeElement : null;
    openMenu(left, top, [
      ...(focused ? editMenuItems(focused) : [
        { label: ACTIONS.undo, icon: "undo", disabled: true, action: () => {} },
        { label: ACTIONS.redo, icon: "redo", disabled: true, action: () => {} },
      ]),
      ...(doc?.kind === "pdf" || doc?.kind === "table" || doc?.kind === "text"
        ? [{ separator: true }, { label: ACTIONS.find, icon: "search", shortcut: "⌘F", action: () => runDocCommand("find") }]
        : []),
    ]);
  }

  function runDocCommand(name: DocCommand) {
    if (doc) void runCommand(doc, name);
  }

  function viewAction(action: "fit" | "actual" | "in" | "out") {
    window.dispatchEvent(new CustomEvent("desk:view", { detail: { winId: win.id, docId: doc?.id, action } }));
  }

  /** View: zoom where the window supports it, greyed elsewhere. */
  function viewMenu(event: MouseEvent) {
    const [left, top] = below(event);
    const image = doc?.kind === "image";
    const pdf = doc?.kind === "pdf";
    openMenu(left, top, [
      { label: "Actual size", icon: "zoom", disabled: !image, action: () => viewAction("actual") },
      { label: "Zoom in", icon: "zoom", disabled: !pdf, action: () => viewAction("in") },
      { label: "Zoom out", icon: "zoom-out", disabled: !pdf, action: () => viewAction("out") },
      { label: "Zoom to fit", icon: "fit", disabled: !image && !pdf, action: () => viewAction("fit") },
      { separator: true },
      { label: win.maximized ? "Restore window" : "Maximize window", icon: "full", action: () => toggleMaximize(win.id, deskW, deskH) },
    ]);
  }

  function toolsMenu(event: MouseEvent) {
    const [left, top] = below(event);
    openMenu(left, top, tools.map((id) => ({
      label: TOOL_LABELS[id] ?? id,
      icon: id.startsWith("rotate") ? "rotate" : id === "crop" ? "crop" : id === "resize" ? "resize" : id === "convert" ? "convert" : id === "compress" ? "compress" : id === "split" ? "split" : id === "extract" ? "download" : id === "extract-to" ? "folder" : "file",
      action: () => runDocCommand(`tool:${id}`),
    })));
  }

  /** Transform: the spreadsheet and text clean-ups and conversions (docs/REDESIGN.md 9). */
  function transformsMenu(event: MouseEvent) {
    const [left, top] = below(event);
    openMenu(left, top, transformMenu<MenuItem>(
      doc?.kind,
      (def) => ({ label: def.label, icon: "wand", action: () => runDocCommand(`transform:${def.id}`) }),
      () => ({ separator: true }),
      doc?.ext ?? "",
    ));
  }

  /** The document name opens the same file menu as its icon and its row in Files. */
  function nameMenu(event: MouseEvent) {
    const [left, top] = below(event);
    if (doc) openMenu(left, top, fileMenuItems(doc).filter((item) => item.label !== ACTIONS.openFile));
  }
</script>

<section
  class="desk-window"
  class:active
  class:maximized={win.maximized}
  class:dragging
  class:resizing
  style={`left:${x}px;top:${y}px;width:${w}px;height:${h}px;z-index:${win.z}`}
  data-win-id={win.id}
  data-doc-id={win.docId}
  aria-label={`${win.title} window`}
  onpointerdown={() => focusWindow(win.id)}
  onfocusin={() => { if (!active) focusWindow(win.id); }}
>
  <header
    class="desk-shell"
    role="toolbar"
    tabindex="0"
    aria-label="Window"
    title="Arrow keys move this window; Shift plus arrow resizes it"
    aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown"
    onkeydown={onHeaderKeydown}
    onpointerdown={onHeaderPointerDown}
    onpointermove={onHeaderPointerMove}
    onpointerup={onHeaderPointerUp}
    onpointercancel={onHeaderPointerUp}
    ondblclick={() => toggleMaximize(win.id, deskW, deskH)}
  >
    <nav class="desk-tabs" aria-label="Menus">
      {#if win.kind === "page"}
        <span class="desk-tab active" aria-current="true">{win.title}</span>
      {:else}
        <span class="desk-tab active" aria-current="true">{workspaceLabel}</span>
        <button type="button" class="desk-tab" aria-haspopup="menu" onclick={fileMenu}>File</button>
        <button type="button" class="desk-tab desk-tab-optional" aria-haspopup="menu" onclick={editMenu}>Edit</button>
        {#if transforms.length}
          <button type="button" class="desk-tab desk-tab-optional" aria-haspopup="menu" onclick={transformsMenu}>{PLACES.transform}</button>
        {/if}
        <button type="button" class="desk-tab desk-tab-optional" aria-haspopup="menu" onclick={viewMenu}>View</button>
        {#if tools.length}
          <button type="button" class="desk-tab desk-tab-optional" aria-haspopup="menu" onclick={toolsMenu}>Tools</button>
        {/if}
      {/if}
    </nav>

    {#if win.kind === "doc"}
      <button type="button" class="desk-docname" aria-haspopup="menu" title="File options" onclick={nameMenu}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={`#i-${iconName}`}></use></svg>
        <span>{win.title}</span>
        {#if doc && $editedDocs.has(doc.id)}<span class="desk-edited">Edited</span>{/if}
        <svg aria-hidden="true" class="ico desk-docname-chevron" viewBox="0 0 256 256"><use href="#i-chevron"></use></svg>
      </button>
    {/if}

    <div class="desk-shell-actions">
      {#if win.kind === "doc"}
        {#if doc?.source === "sample"}<span class="desk-saved">Example</span>{/if}
      {/if}
      <button type="button" class="desk-iconbtn" title="Help" aria-label="Help" onclick={() => openHelp(helpTopic)}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-help"></use></svg>
      </button>
    </div>

    <div class="desk-controls">
      <button type="button" aria-label="Minimize" title="Minimize" onclick={(e) => { e.stopPropagation(); minimizeWindow(win.id); }}>
        <svg aria-hidden="true" viewBox="0 0 10 10"><path d="M2 5h6"/></svg>
      </button>
      <button type="button" aria-label={win.maximized ? "Restore" : "Maximize"} title={win.maximized ? "Restore" : "Maximize"} onclick={(e) => { e.stopPropagation(); toggleMaximize(win.id, deskW, deskH); }}>
        {#if win.maximized}
          <svg aria-hidden="true" viewBox="0 0 10 10"><rect x="1.5" y="3.5" width="5" height="5"/><path d="M3.5 3.5V1.5h5v5h-2"/></svg>
        {:else}
          <svg aria-hidden="true" viewBox="0 0 10 10"><rect x="2" y="2" width="6" height="6"/></svg>
        {/if}
      </button>
      <button type="button" class="close" aria-label="Close" title="Close" onclick={(e) => { e.stopPropagation(); closeWindow(win.id); }}>
        <svg aria-hidden="true" viewBox="0 0 10 10"><path d="M2 2l6 6M8 2l-6 6"/></svg>
      </button>
    </div>
  </header>

  <div class="desk-window-body">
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

  <div class="desk-resize n" role="separator" aria-label="Resize n" onpointerdown={(event) => onResizeStart(event, "n")}></div>
  <div class="desk-resize s" role="separator" aria-label="Resize s" onpointerdown={(event) => onResizeStart(event, "s")}></div>
  <div class="desk-resize e" role="separator" aria-label="Resize e" onpointerdown={(event) => onResizeStart(event, "e")}></div>
  <div class="desk-resize w" role="separator" aria-label="Resize w" onpointerdown={(event) => onResizeStart(event, "w")}></div>
  <div class="desk-resize ne" role="separator" aria-label="Resize ne" onpointerdown={(event) => onResizeStart(event, "ne")}></div>
  <div class="desk-resize nw" role="separator" aria-label="Resize nw" onpointerdown={(event) => onResizeStart(event, "nw")}></div>
  <div class="desk-resize se" role="separator" aria-label="Resize se" onpointerdown={(event) => onResizeStart(event, "se")}></div>
  <div class="desk-resize sw" role="separator" aria-label="Resize sw" onpointerdown={(event) => onResizeStart(event, "sw")}></div>
</section>
