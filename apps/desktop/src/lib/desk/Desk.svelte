<script lang="ts">
  import { onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import type { DeskWin, Doc, Point } from "./types";
  import { SPONSORS, WALLPAPERS, DESK_WALLPAPER_ROOT } from "./sponsors";
  import {
    docs, windows, icons, activeId, prefs,
    initDesk, setDeskMetrics, openDoc, openPage, closeWindow, minimizeWindow,
    toggleMaximize, updateWindowBounds, placeIcon, removeIcon, showDesktop,
    resetDesk, setWallpaper, toggleTheme, focusWindow, importFiles, persistWorkspace,
    tileWindows, cascadeWindows,
  } from "./state";
  import { pickFiles } from "./files";
  import { requestPersistentStorage, storageEstimate } from "./storage";
  import { closeMenu, openMenu } from "./menu";
  import { copySelection, cutSelection, pasteSelection, selectAllIn, undoIn } from "./editing";
  import { commandOpen, helpOpen, wallpaperOpen, toast, showToast, openHelp, closeHelp, openWallpaperPicker, closeWallpaperPicker } from "./ui";
  import ContextMenu from "./ContextMenu.svelte";
  import DeskWindow from "./DeskWindow.svelte";
  import CommandPalette from "./CommandPalette.svelte";

  let deskAreaEl: HTMLDivElement | undefined;
  let deskW = 0;
  let deskH = 0;
  let started = false;
  let dropActive = false;
  let dropTitle = "Drop to add to the desktop";
  let dropCopy = "The file icon lands where you drop it.";
  let helpDialogEl: HTMLDialogElement | undefined;
  let wallpaperDialogEl: HTMLDialogElement | undefined;
  let storageText = "Checking this browser’s storage…";

  function formatBytes(bytes: number): string {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }

  async function readStorage() {
    const estimate = await storageEstimate();
    if (!estimate) {
      storageText = "This browser keeps the workspace on this device.";
      return;
    }
    storageText = `About ${formatBytes(estimate.usage)} used of ${formatBytes(estimate.quota)} available to this site.`;
  }

  async function keepStorage() {
    const kept = await requestPersistentStorage();
    await readStorage();
    showToast(kept ? "This browser will try to keep your files." : "This browser decides when to keep site data. Keep a copy of anything important elsewhere.");
  }

  $: if (started && deskW && deskH) setDeskMetrics(deskW, deskH);
  $: wallpaperUrl = `${DESK_WALLPAPER_ROOT}/${$prefs.wallpaper}.png`;
  $: visibleWindows = $windows.filter((win) => !win.minimized).sort((a, b) => a.z - b.z);
  $: desktopFiles = Object.entries($icons)
    .map(([docId, position]) => ({ doc: $docs.find((item) => item.id === docId), position, docId }))
    .filter((entry): entry is { doc: Doc; position: Point; docId: string } => !!entry.doc);
  $: commandItems = [
    { label: "Open files", icon: "folder", hint: "Files", run: () => shortcut("files") },
    { label: "Add files to desktop…", icon: "plus", run: () => pickFiles("desktop") },
    { label: "Open Welcome", icon: "info", run: () => shortcut("welcome") },
    { label: "Download EditFiles", icon: "download", run: () => shortcut("download") },
    { label: "Change wallpaper…", icon: "image", run: openWallpaperPicker },
    { label: "Switch appearance", icon: $prefs.theme === "dark" ? "sun" : "moon", run: toggleTheme },
    { label: "Show desktop", icon: "window", run: showDesktop },
    ...(deskW >= 720
      ? [
          { label: "Tile windows", icon: "window", run: () => { if (!tileWindows(deskW, deskH)) showToast("Too many windows to tile at this size. Use Cascade instead."); } },
          { label: "Cascade windows", icon: "window", run: () => cascadeWindows(deskW, deskH) },
        ]
      : []),
    { label: "Help", icon: "help", hint: "?", run: openHelp },
  ];

  $: if (helpDialogEl) {
    if ($helpOpen && !helpDialogEl.open) {
      helpDialogEl.showModal();
      void readStorage();
    }
    if (!$helpOpen && helpDialogEl.open) helpDialogEl.close();
  }
  $: if (wallpaperDialogEl) {
    if ($wallpaperOpen && !wallpaperDialogEl.open) wallpaperDialogEl.showModal();
    if (!$wallpaperOpen && wallpaperDialogEl.open) wallpaperDialogEl.close();
  }

  function metrics() {
    return { w: deskW || 1024, h: deskH || 768 };
  }

  function shortcut(page: "welcome" | "files" | "download") {
    const { w, h } = metrics();
    openPage(page, w, h);
  }

  function iconFor(doc: Doc): string {
    return doc.kind === "pdf" ? "file-pdf" : doc.kind === "table" ? "file-csv" : doc.kind === "image" ? "file-image" : "file-text";
  }

  function openFile(docId: string) {
    const { w, h } = metrics();
    openDoc(docId, w, h);
  }

  function onIconClick(event: MouseEvent, docId: string) {
    const button = event.currentTarget as HTMLElement;
    if (button.dataset.suppress === "1") {
      event.preventDefault();
      return;
    }
    openFile(docId);
  }

  function startIconDrag(event: PointerEvent, docId: string, button: HTMLElement) {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const startLeft = parseFloat(button.style.left) || 0;
    const startTop = parseFloat(button.style.top) || 0;
    let moved = false;
    button.setPointerCapture?.(event.pointerId);
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 5) return;
      moved = true;
      button.classList.add("dragging");
      button.style.left = `${Math.min(Math.max(0, startLeft + dx), Math.max(0, deskW - 92))}px`;
      button.style.top = `${Math.min(Math.max(0, startTop + dy), Math.max(0, deskH - 96))}px`;
    };
    const up = () => {
      button.removeEventListener("pointermove", move);
      button.removeEventListener("pointerup", up);
      button.removeEventListener("pointercancel", up);
      button.classList.remove("dragging");
      if (moved) {
        const { w, h } = metrics();
        placeIcon(docId, { x: parseFloat(button.style.left) || startLeft, y: parseFloat(button.style.top) || startTop }, w, h);
        button.dataset.suppress = "1";
        setTimeout(() => { button.dataset.suppress = "0"; }, 0);
      }
    };
    button.addEventListener("pointermove", move);
    button.addEventListener("pointerup", up);
    button.addEventListener("pointercancel", up);
  }

  function showFileMenu(event: MouseEvent, docId: string) {
    event.preventDefault();
    event.stopPropagation();
    const { w, h } = metrics();
    openMenu(event.clientX, event.clientY, [
      { label: "Open", icon: "open", action: () => openFile(docId) },
      { label: "Show in Files", icon: "folder", action: () => openPage("files", w, h) },
      { label: "File info", icon: "info", action: () => showToast($docs.find((doc) => doc.id === docId)?.name ?? "File") },
      { separator: true },
      { label: "Remove from desktop", icon: "close", danger: true, action: () => removeIcon(docId) },
    ]);
  }

  function clipboardMessage(result: "ok" | "empty" | "blocked", action: "copy" | "cut" | "paste") {
    if (result === "ok") {
      showToast(action === "copy" ? "Copied." : action === "cut" ? "Cut." : "Pasted.");
      return;
    }
    if (result === "empty") {
      showToast("Nothing is selected.");
      return;
    }
    showToast(action === "paste" ? "Paste is not available. Use your keyboard." : "The clipboard is not available.");
  }

  async function copyTarget(target: HTMLElement) {
    clipboardMessage(await copySelection(target), "copy");
  }

  async function cutTarget(target: HTMLElement) {
    clipboardMessage(await cutSelection(target), "cut");
  }

  async function pasteTarget(target: HTMLElement) {
    clipboardMessage(await pasteSelection(target), "paste");
  }

  function selectAllTarget(target: HTMLElement) {
    selectAllIn(target);
  }

  function editMenu(target: HTMLElement, x: number, y: number) {
    openMenu(x, y, [
      { label: "Undo", icon: "undo", shortcut: "⌘Z", action: () => undoIn(target) },
      { separator: true },
      { label: "Cut", icon: "file", shortcut: "⌘X", action: () => void cutTarget(target) },
      { label: "Copy", icon: "file", shortcut: "⌘C", action: () => void copyTarget(target) },
      { label: "Paste", icon: "file", shortcut: "⌘V", action: () => void pasteTarget(target) },
      { separator: true },
      { label: "Select all", icon: "check", shortcut: "⌘A", action: () => selectAllTarget(target) },
    ]);
  }

  function linkMenu(anchor: HTMLAnchorElement, x: number, y: number) {
    const href = anchor.href;
    const internal = href.startsWith(window.location.origin);
    openMenu(x, y, [
      {
        label: internal ? "Open link" : "Open in a new tab",
        icon: "open",
        action: () => {
          if (internal) window.location.assign(href);
          else window.open(href, "_blank", "noopener,noreferrer");
        },
      },
      {
        label: "Copy link",
        icon: "file",
        action: () => void navigator.clipboard.writeText(href).then(() => showToast("Link copied.")).catch(() => showToast("The clipboard is not available.")),
      },
    ]);
  }

  function windowMenu(win: DeskWin, x: number, y: number) {
    const { w, h } = metrics();
    openMenu(x, y, [
      { label: "Minimize", icon: "window", action: () => minimizeWindow(win.id) },
      { label: win.maximized ? "Restore" : "Maximize", icon: "window", action: () => toggleMaximize(win.id, w, h) },
      { label: "Snap left", icon: "window", action: () => updateWindowBounds(win.id, { x: 0, y: 0, w: Math.floor(w / 2), h }) },
      { label: "Snap right", icon: "window", action: () => updateWindowBounds(win.id, { x: Math.ceil(w / 2), y: 0, w: Math.floor(w / 2), h }) },
      { separator: true },
      { label: "Close", icon: "close", danger: true, action: () => closeWindow(win.id) },
    ]);
  }

  function docMenu(win: DeskWin, x: number, y: number) {
    const doc = $docs.find((item) => item.id === win.docId);
    openMenu(x, y, [
      { label: doc ? `${doc.name} info` : "File info", icon: "info", action: () => showToast(doc ? `${doc.name} · local only` : "No file info") },
      { label: "Show in Files", icon: "folder", action: () => openPage("files", metrics().w, metrics().h) },
      { separator: true },
      { label: "Close", icon: "close", danger: true, action: () => closeWindow(win.id) },
    ]);
  }

  function pageMenu(win: DeskWin, x: number, y: number) {
    const { w, h } = metrics();
    if (win.page === "files") {
      openMenu(x, y, [
        { label: "Add files to desktop…", icon: "plus", action: () => pickFiles("desktop") },
        { label: "Open files", icon: "folder", action: () => openPage("files", w, h) },
        { separator: true },
        { label: "Close", icon: "close", danger: true, action: () => closeWindow(win.id) },
        { label: "Help", icon: "help", action: openHelp },
      ]);
      return;
    }
    if (win.page === "download") {
      openMenu(x, y, [
        { label: "Copy page link", icon: "file", action: () => void navigator.clipboard.writeText(`${window.location.origin}/download`).then(() => showToast("Link copied.")).catch(() => showToast("The clipboard is not available.")) },
        { label: "Open the public page", icon: "open", action: () => window.open("/download", "_blank", "noopener,noreferrer") },
        { separator: true },
        { label: "Close", icon: "close", danger: true, action: () => closeWindow(win.id) },
        { label: "Help", icon: "help", action: openHelp },
      ]);
      return;
    }
    openMenu(x, y, [
      { label: "Open files", icon: "folder", action: () => openPage("files", w, h) },
      { separator: true },
      { label: "Close", icon: "close", danger: true, action: () => closeWindow(win.id) },
      { label: "Help", icon: "help", action: openHelp },
    ]);
  }

  function shortcutMenu(page: "welcome" | "files" | "download", x: number, y: number) {
    const { w, h } = metrics();
    if (page === "files") {
      openMenu(x, y, [
        { label: "Open Files", icon: "open", action: () => openPage("files", w, h) },
        { label: "Add files to desktop…", icon: "plus", action: () => pickFiles("desktop") },
      ]);
      return;
    }
    if (page === "download") {
      openMenu(x, y, [
        { label: "Open Download", icon: "open", action: () => openPage("download", w, h) },
        { label: "Open the public page", icon: "open", action: () => window.open("/download", "_blank", "noopener,noreferrer") },
        { label: "Copy link", icon: "file", action: () => void navigator.clipboard.writeText(`${window.location.origin}/download`).then(() => showToast("Link copied.")).catch(() => showToast("The clipboard is not available.")) },
      ]);
      return;
    }
    openMenu(x, y, [{ label: "Open Welcome", icon: "open", action: () => openPage("welcome", w, h) }]);
  }

  function dockChipMenu(item: DeskWin, x: number, y: number) {
    const { w, h } = metrics();
    openMenu(x, y, [
      { label: item.minimized ? "Show" : "Focus", icon: "window", action: () => focusWindow(item.id) },
      { label: "Minimize", icon: "window", disabled: item.minimized, action: () => minimizeWindow(item.id) },
      { label: item.maximized ? "Restore" : "Maximize", icon: "window", action: () => toggleMaximize(item.id, w, h) },
      ...(item.kind === "doc"
        ? [{ label: "Show in Files", icon: "folder", action: () => openPage("files", w, h) }]
        : []),
      { separator: true },
      { label: "Close", icon: "close", danger: true, action: () => closeWindow(item.id) },
    ]);
  }

  function openDesktopMenu(x: number, y: number) {
    const { w, h } = metrics();
    openMenu(x, y, [
      { label: "Open files", icon: "folder", action: () => openPage("files", w, h) },
      { label: "Add files to desktop…", icon: "plus", action: () => pickFiles("desktop") },
      { label: "Welcome", icon: "info", action: () => openPage("welcome", w, h) },
      { label: "Download EditFiles", icon: "download", action: () => openPage("download", w, h) },
      { separator: true },
      { label: "Change wallpaper…", icon: "image", action: openWallpaperPicker },
      { label: "Help", icon: "help", action: openHelp },
    ]);
  }

  function dockMenu(x: number, y: number) {
    const { w, h } = metrics();
    openMenu(x, y, [
      { label: "Files", icon: "folder", action: () => openPage("files", w, h) },
      { label: "Add files to desktop…", icon: "plus", action: () => pickFiles("desktop") },
      { label: "Show desktop", icon: "window", action: showDesktop },
      { label: $prefs.theme === "dark" ? "Use the light theme" : "Use the dark theme", icon: $prefs.theme === "dark" ? "sun" : "moon", action: toggleTheme },
      { label: "Help", icon: "help", action: openHelp },
    ]);
  }

  function onContextMenu(event: MouseEvent) {
    event.preventDefault();
    if (event.target instanceof Element && event.target.closest(".desk-context-menu")) return;
    const target = event.target as Element;
    const editable = target.closest("input, textarea, [contenteditable='true']") as HTMLElement | null;
    if (editable) { editMenu(editable, event.clientX, event.clientY); return; }

    const iconEl = target.closest(".desk-file-icon") as HTMLElement | null;
    if (iconEl) { showFileMenu(event, iconEl.dataset.docId ?? ""); return; }

    const sponsorEl = target.closest(".desk-sponsor") as HTMLAnchorElement | null;
    if (sponsorEl) {
      openMenu(event.clientX, event.clientY, [
        { label: "Open sponsor", icon: "open", action: () => window.open(sponsorEl.href, "_blank", "noopener,noreferrer") },
        { label: "Copy link", icon: "file", action: () => void navigator.clipboard.writeText(sponsorEl.href).then(() => showToast("Link copied.")).catch(() => showToast("The clipboard is not available.")) },
      ]);
      return;
    }

    const shortcutEl = target.closest(".desk-shortcut") as HTMLElement | null;
    if (shortcutEl) {
      const page = shortcutEl.dataset.page as "welcome" | "files" | "download" | undefined;
      if (page) shortcutMenu(page, event.clientX, event.clientY);
      return;
    }

    const anchor = target.closest("a[href]") as HTMLAnchorElement | null;
    if (anchor) { linkMenu(anchor, event.clientX, event.clientY); return; }

    const winEl = target.closest(".desk-window") as HTMLElement | null;
    const win = winEl ? $windows.find((item) => item.id === winEl.dataset.winId) : undefined;
    if (winEl && win) {
      if (target.closest(".desk-shell")) windowMenu(win, event.clientX, event.clientY);
      else if (win.kind === "page") pageMenu(win, event.clientX, event.clientY);
      else docMenu(win, event.clientX, event.clientY);
      return;
    }

    const dockItemEl = target.closest(".desk-dock-item") as HTMLElement | null;
    if (dockItemEl) {
      const item = $windows.find((entry) => entry.id === dockItemEl.dataset.winId);
      if (item) dockChipMenu(item, event.clientX, event.clientY);
      return;
    }

    if (target.closest(".desk-dock")) { dockMenu(event.clientX, event.clientY); return; }
    if (target.closest(".desk-dialog")) { openMenu(event.clientX, event.clientY, [{ label: "Close", icon: "close", action: () => { closeHelp(); closeWallpaperPicker(); } }]); return; }
    openDesktopMenu(event.clientX, event.clientY);
  }

  function onDragOver(event: DragEvent) {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    const overWindow = event.target instanceof Element && !!event.target.closest(".desk-window");
    dropTitle = overWindow ? "Drop to open" : "Drop to add to the desktop";
    dropCopy = overWindow ? "The file opens in a window. It won't be added to the desktop." : "The file icon lands where you drop it.";
    dropActive = true;
  }

  function onDragLeave(event: DragEvent) {
    if (event.relatedTarget) return;
    dropActive = false;
  }

  async function onDrop(event: DragEvent) {
    event.preventDefault();
    dropActive = false;
    const files = [...(event.dataTransfer?.files ?? [])];
    if (!files.length) return;
    const overWindow = event.target instanceof Element && !!event.target.closest(".desk-window");
    const rect = deskAreaEl?.getBoundingClientRect();
    const point = overWindow || !rect ? null : { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const { w, h } = metrics();
    const count = await importFiles(files, { mode: overWindow ? "open" : "desktop", point, deskW: w, deskH: h });
    showToast(count ? `${count} file${count === 1 ? "" : "s"} ${overWindow ? "opened" : "added to the desktop"}.` : "This file type needs the desktop app.");
  }

  function doReset() {
    const { w, h } = metrics();
    closeHelp();
    resetDesk(w, h);
    showToast("Workspace reset.");
  }

  function selectWallpaper(id: string) {
    setWallpaper(id);
    showToast(`Wallpaper: ${WALLPAPERS.find((item) => item.id === id)?.name ?? "changed"}.`);
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      const focused = document.activeElement;
      const target = focused instanceof HTMLElement && focused !== document.body ? focused : deskAreaEl;
      if (!target) return;
      event.preventDefault();
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: rect.left + Math.min(rect.width / 2, 140),
        clientY: rect.top + Math.min(rect.height / 2, 90),
      }));
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (get(commandOpen)) {
        commandOpen.set(false);
      } else {
        closeMenu();
        commandOpen.set(true);
      }
      return;
    }
    if (event.target instanceof Element && event.target.closest("input, textarea, [contenteditable='true']")) return;
    if (event.altKey && (event.key === "w" || event.key === "m")) {
      const id = get(activeId);
      if (!id) return;
      event.preventDefault();
      if (event.key === "w") closeWindow(id);
      else minimizeWindow(id);
    }
  }

  onMount(() => {
    let cancelled = false;
    void (async () => {
      await tick();
      if (cancelled) return;
      started = true;
      const { w, h } = metrics();
      await initDesk(w, h);
      const requested = new URLSearchParams(location.search).get("open");
      if (requested === "files" || requested === "download" || requested === "welcome") {
        openPage(requested, w, h);
        history.replaceState(null, "", location.pathname);
      }
    })();
    const save = () => void persistWorkspace();
    const onVisibility = () => { if (document.visibilityState === "hidden") save(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("beforeunload", save);
    window.addEventListener("pagehide", save);

    let pressTimer: number | undefined;
    let pressStart: { x: number; y: number } | null = null;
    let suppressClick = false;
    const clearPress = () => {
      clearTimeout(pressTimer);
      pressTimer = undefined;
      pressStart = null;
    };
    const onTouchDown = (event: PointerEvent) => {
      if (event.pointerType !== "touch" || event.button !== 0) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(".desk-root") || target.closest(".desk-context-menu")) return;
      pressStart = { x: event.clientX, y: event.clientY };
      clearTimeout(pressTimer);
      pressTimer = window.setTimeout(() => {
        if (!pressStart) return;
        suppressClick = true;
        target.dispatchEvent(new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: pressStart.x,
          clientY: pressStart.y,
        }));
        pressTimer = undefined;
      }, 520);
    };
    const onTouchMove = (event: PointerEvent) => {
      if (!pressStart) return;
      if (Math.abs(event.clientX - pressStart.x) > 10 || Math.abs(event.clientY - pressStart.y) > 10) clearPress();
    };
    const onTouchUp = () => clearPress();
    const onClickCapture = (event: MouseEvent) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("pointerdown", onTouchDown, { passive: true });
    window.addEventListener("pointermove", onTouchMove, { passive: true });
    window.addEventListener("pointerup", onTouchUp, { passive: true });
    window.addEventListener("pointercancel", onTouchUp, { passive: true });
    window.addEventListener("click", onClickCapture, true);

    return () => {
      cancelled = true;
      clearPress();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("beforeunload", save);
      window.removeEventListener("pagehide", save);
      window.removeEventListener("pointerdown", onTouchDown);
      window.removeEventListener("pointermove", onTouchMove);
      window.removeEventListener("pointerup", onTouchUp);
      window.removeEventListener("pointercancel", onTouchUp);
      window.removeEventListener("click", onClickCapture, true);
    };
  });
</script>

<svelte:window onkeydown={onWindowKeydown} oncontextmenu={onContextMenu} />

<div
  class="desk-root"
  role="application"
  aria-label="EditFiles desk"
  data-wallpaper={$prefs.wallpaper}
  style={`--desk-wallpaper:url(${wallpaperUrl})`}
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
>
  <div class="desk-area" bind:this={deskAreaEl} bind:clientWidth={deskW} bind:clientHeight={deskH}>
    <main class="desk-surface">
      <nav class="desk-shortcuts" aria-label="Desktop">
        <button type="button" class="desk-shortcut" data-page="files" onclick={() => shortcut("files")}>
          <svg class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg>
          <span>Files</span>
        </button>
        <button type="button" class="desk-shortcut" data-page="download" onclick={() => shortcut("download")}>
          <svg class="ico" viewBox="0 0 256 256"><use href="#i-download"></use></svg>
          <span>Download</span>
        </button>
        <button type="button" class="desk-shortcut" data-page="welcome" onclick={() => shortcut("welcome")}>
          <svg class="ico" viewBox="0 0 256 256"><use href="#i-info"></use></svg>
          <span>Welcome</span>
        </button>
      </nav>

      {#each desktopFiles as entry (entry.docId)}
        <button
          type="button"
          class="desk-file-icon"
          data-doc-id={entry.docId}
          style={`left:${entry.position.x}px;top:${entry.position.y}px`}
          title={entry.doc.name}
          onpointerdown={(event) => startIconDrag(event, entry.docId, event.currentTarget as HTMLElement)}
          onclick={(event) => onIconClick(event, entry.docId)}
        >
          <span class="desk-file-art {entry.doc.kind}">
            <svg class="ico" viewBox="0 0 256 256"><use href={`#i-${iconFor(entry.doc)}`}></use></svg>
          </span>
          <span class="desk-file-label">{entry.doc.name}</span>
        </button>
      {/each}

      <section class="desk-sponsors" aria-label="Sponsored by">
        <div class="desk-sponsors-head">
          <span>Sponsored by</span>
          <span>Our sites</span>
        </div>
        <div class="desk-sponsor-grid">
          {#each SPONSORS as sponsor}
            <a class="desk-sponsor" href={sponsor.url} target="_blank" rel="noreferrer">
              <b>{sponsor.name}</b>
              <span>{sponsor.note}</span>
            </a>
          {/each}
        </div>
      </section>
    </main>

    <div class="desk-windows">
      {#each visibleWindows as win (win.id)}
        <DeskWindow win={win} active={win.id === $activeId} deskW={deskW} deskH={deskH} />
      {/each}
    </div>

    {#if dropActive}
      <div class="desk-drop-overlay">
        <div>
          <svg class="ico" viewBox="0 0 256 256"><use href="#i-download"></use></svg>
          <b>{dropTitle}</b>
          <span>{dropCopy}</span>
        </div>
      </div>
    {/if}
  </div>

  <nav class="desk-dock" aria-label="Desk">
    <button type="button" class="desk-dock-home" title="Show desktop" onclick={showDesktop}>
      <svg class="ico" viewBox="0 0 256 256"><use href="#i-window"></use></svg>
      <span>Desk</span>
    </button>
    <span class="desk-dock-divider"></span>
    <div class="desk-dock-windows">
      {#if !$windows.length}
        <span class="desk-dock-empty">No windows open</span>
      {:else}
        {#each $windows as win (win.id)}
          <div
            class="desk-dock-item"
            class:active={win.id === $activeId && !win.minimized}
            class:minimized={win.minimized}
            data-win-id={win.id}
            role="button"
            tabindex="0"
            title={win.title}
            onclick={() => focusWindow(win.id)}
            onkeydown={(event) => (event.key === "Enter" || event.key === " ") && focusWindow(win.id)}
          >
            <svg class="ico" viewBox="0 0 256 256"><use href={win.kind === "page" ? win.page === "download" ? "#i-download" : win.page === "welcome" ? "#i-info" : "#i-folder" : win.docKind === "pdf" ? "#i-file-pdf" : win.docKind === "table" ? "#i-file-csv" : win.docKind === "image" ? "#i-file-image" : "#i-file-text"}></use></svg>
            <span>{win.title}</span>
            <button type="button" class="desk-dock-close" aria-label={`Close ${win.title}`} onclick={(event) => { event.stopPropagation(); closeWindow(win.id); }}>
              <svg class="ico" viewBox="0 0 256 256"><use href="#i-close"></use></svg>
            </button>
          </div>
        {/each}
      {/if}
    </div>
    <div class="desk-dock-actions">
      <span class="desk-dock-status">Local only</span>
      <button type="button" class="desk-dock-btn" aria-label="Files" onclick={() => shortcut("files")}>
        <svg class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg><span>Files</span>
      </button>
      <button type="button" class="desk-dock-btn icon-only" title="Download EditFiles" aria-label="Download EditFiles" onclick={() => shortcut("download")}>
        <svg class="ico" viewBox="0 0 256 256"><use href="#i-download"></use></svg>
      </button>
      <button type="button" class="desk-dock-btn icon-only" title="Switch appearance" aria-label="Switch appearance" onclick={toggleTheme}>
        <svg class="ico" viewBox="0 0 256 256"><use href={$prefs.theme === "dark" ? "#i-sun" : "#i-moon"}></use></svg>
      </button>
      <button type="button" class="desk-dock-btn icon-only" title="Help" aria-label="Help" onclick={openHelp}>
        <svg class="ico" viewBox="0 0 256 256"><use href="#i-help"></use></svg>
      </button>
    </div>
  </nav>

  <CommandPalette items={commandItems} />
</div>

<ContextMenu />

<dialog class="desk-dialog" bind:this={helpDialogEl} onclose={closeHelp}>
  <div class="desk-dialog-head"><b>EditFiles</b><button type="button" onclick={closeHelp} aria-label="Close">×</button></div>
  <div class="desk-dialog-body">
    <p class="desk-kicker">Help</p>
    <h2>Edit and convert files on this computer.</h2>
    <p class="desk-lede">Open a file from Files, or drop it on the background to keep it close. Everything stays in this browser on this device.</p>
    <h3>Add files</h3>
    <ul>
      <li>Drop files on the background to keep their icons here.</li>
      <li>Drop files on a window to open them without keeping an icon.</li>
      <li>Use “Add files to desktop…” in Files to pin without opening.</li>
    </ul>
    <h3>Where files live</h3>
    <p>The browser keeps your workspace on this device. Clearing browser data or a storage cleanup can remove it. The desktop app keeps a real folder on your computer.</p>
    <p class="desk-note">{storageText}</p>
    <button type="button" class="btn-outline" onclick={keepStorage}>Ask this browser to keep my files</button>
    <h3>Shortcuts</h3>
    <p><kbd>⌘K</kbd> commands · <kbd>Alt W</kbd> close focused · <kbd>Alt M</kbd> minimize focused · <kbd>Shift F10</kbd> menu on a control</p>
    <p class="desk-note">On a touch screen, press and hold for the same menu. PDF, image, table and text files open here. Video, audio and archives open in the desktop app.</p>
  </div>
  <div class="desk-dialog-actions">
    <button type="button" class="btn-outline" onclick={() => { closeHelp(); openWallpaperPicker(); }}>Wallpaper…</button>
    <button type="button" class="btn-outline" onclick={doReset}>Reset desk</button>
    <button type="button" class="btn-primary" onclick={closeHelp}>Done</button>
  </div>
</dialog>

<dialog class="desk-dialog desk-wallpaper-dialog" bind:this={wallpaperDialogEl} onclose={closeWallpaperPicker}>
  <div class="desk-dialog-head"><b>Wallpaper</b><button type="button" onclick={closeWallpaperPicker} aria-label="Close">×</button></div>
  <div class="desk-dialog-body">
    <p class="desk-kicker">Background</p>
    <h2>Choose a desk background.</h2>
    <div class="desk-wallpaper-grid">
      {#each WALLPAPERS as wallpaper}
        <button type="button" class:selected={$prefs.wallpaper === wallpaper.id} onclick={() => selectWallpaper(wallpaper.id)}>
          <span style={`background-image:url(${DESK_WALLPAPER_ROOT}/thumbs/${wallpaper.id}.jpg)`}></span>
          <b>{wallpaper.name}</b>
        </button>
      {/each}
    </div>
  </div>
  <div class="desk-dialog-actions">
    <button type="button" class="btn-primary" onclick={closeWallpaperPicker}>Done</button>
  </div>
</dialog>

{#if $toast}
  <div class="desk-toast" role="status">{$toast}</div>
{/if}
