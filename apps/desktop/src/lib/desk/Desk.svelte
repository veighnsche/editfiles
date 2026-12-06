<script lang="ts">
  import { onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import type { DeskWin, Doc, Point } from "./types";
  import { SPONSORS, WALLPAPERS, wallpaperFile } from "./sponsors";
  import {
    docs, windows, icons, activeId, prefs,
    initDesk, setDeskMetrics, openDoc, openPage, closeWindow, minimizeWindow,
    placeIcon, removeIcon, showDesktop,
    resetDesk, setWallpaper, toggleTheme, focusWindow, importFiles, importSummary, persistWorkspace,
    tileWindows, cascadeWindows, claimDeskWriter,
  } from "./state";
  import { pickFiles, selectFiles } from "./files";
  import { docIcon, formatBytes, pageIcon } from "./labels";
  import { isStandalone, requestInstall } from "./pwa";
  import {
    downloadWorkspaceBackup,
    parseWorkspaceBackup,
    restoreWorkspaceBackup,
    type WorkspaceBackup,
  } from "./backup";
  import { requestPersistentStorage, storageEstimate } from "./storage";
  import { closeMenu, openMenu } from "./menu";
  import { editMenuItems } from "./editMenu";
  import { runDocCommand } from "./commands";
  import { createNew, openNewChooser } from "./create";
  import NewChooser from "../NewChooser.svelte";
  import { BLANK_OPTIONS, TEMPLATE_OPTIONS } from "../newChoices";
  import { linkMenuItems, windowMenuItems } from "./menus";
  import { newOpen, commandOpen, helpOpen, wallpaperOpen, toast, showToast, holdToast, runToastAction, openHelp, closeHelp, openWallpaperPicker, closeWallpaperPicker } from "./ui";
  import ContextMenu from "../ContextMenu.svelte";
  import DeskWindow from "./DeskWindow.svelte";
  import CommandPalette from "./CommandPalette.svelte";
  import DeskDialog from "./DeskDialog.svelte";

  let deskAreaEl: HTMLDivElement | undefined;
  let deskW = 0;
  let deskH = 0;
  let started = false;
  let blocked = false;
  let dropActive = false;
  let dropTitle = "Drop to add to the desktop";
  let dropCopy = "The file icon lands where you drop it.";
  let pendingBackup: WorkspaceBackup | null = null;
  let backupBusy = false;
  let storageText = "Checking this browser’s storage…";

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
  $: wallpaperUrl = wallpaperFile($prefs.wallpaper, $prefs.theme);
  $: visibleWindows = $windows.filter((win) => !win.minimized).sort((a, b) => a.z - b.z);
  $: shortcutsCovered = $windows.some((win) => {
    if (win.minimized) return false;
    const bounds = win.bounds;
    return bounds.x < 112 && bounds.y < 300 && bounds.x + bounds.w > 20 && bounds.y + bounds.h > 24;
  });
  $: sponsorsCovered =
    deskW > 0 &&
    $windows.some((win) => {
      if (win.minimized) return false;
      const bounds = win.bounds;
      return (
        bounds.x < deskW - 12 &&
        bounds.x + bounds.w > deskW - 286 &&
        bounds.y < 270 &&
        bounds.y + bounds.h > 12
      );
    });
  $: desktopFiles = Object.entries($icons)
    .map(([docId, position]) => ({ doc: $docs.find((item) => item.id === docId), position, docId }))
    .filter((entry): entry is { doc: Doc; position: Point; docId: string } => !!entry.doc);
  $: commandItems = [
    { label: "Open files", icon: "folder", hint: "Files", run: () => shortcut("files") },
    { label: "Add files to desktop…", icon: "plus", run: () => pickFiles("desktop") },
    { label: "Open Welcome", icon: "info", run: () => shortcut("welcome") },
    { label: "New…", icon: "plus", hint: "Alt N", run: openNewChooser },
    { label: "Templates", icon: "wand", run: () => shortcut("generator") },
    { label: "Batch process files…", icon: "list", run: () => shortcut("batch") },
    { label: "Download EditFiles", icon: "download", run: () => shortcut("download") },
    { label: "Change wallpaper…", icon: "image", run: openWallpaperPicker },
    ...(!isStandalone() ? [{ label: "Install EditFiles", icon: "install", run: installApp }] : []),
    { label: "Switch appearance", icon: $prefs.theme === "dark" ? "sun" : "moon", run: toggleTheme },
    { label: "Show desktop", icon: "window", run: showDesktop },
    { label: "Export workspace backup", icon: "download", run: exportBackup },
    { label: "Import workspace backup…", icon: "open", run: chooseBackup },
    ...(deskW >= 720
      ? [
          { label: "Tile windows", icon: "window", run: () => { if (!tileWindows(deskW, deskH)) showToast("Too many windows to tile at this size. Use Cascade instead."); } },
          { label: "Cascade windows", icon: "window", run: () => cascadeWindows(deskW, deskH) },
        ]
      : []),
    { label: "Help", icon: "help", hint: "?", run: openHelp },
  ];

  $: if ($helpOpen) void readStorage();


  function metrics() {
    return { w: deskW || 1024, h: deskH || 768 };
  }

  function shortcut(page: "welcome" | "files" | "download" | "generator" | "batch") {
    const { w, h } = metrics();
    openPage(page, w, h);
  }

  function iconFor(doc: Doc): string {
    return docIcon(doc.kind, doc.ext);
  }

  function openFile(docId: string) {
    const { w, h } = metrics();
    openDoc(docId, w, h);
  }

  function onIconKeydown(event: KeyboardEvent, docId: string) {
    if (!event.shiftKey) return;
    const directions = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    if (!directions.includes(event.key)) return;
    const current = $icons[docId];
    if (!current) return;
    event.preventDefault();
    const next = { ...current };
    if (event.key === "ArrowLeft") next.x -= 96;
    if (event.key === "ArrowRight") next.x += 96;
    if (event.key === "ArrowUp") next.y -= 88;
    if (event.key === "ArrowDown") next.y += 88;
    placeIcon(docId, next, deskW, deskH);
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

  function editMenu(target: HTMLElement, x: number, y: number) {
    openMenu(x, y, editMenuItems(target));
  }

  function linkMenu(anchor: HTMLAnchorElement, x: number, y: number) {
    openMenu(x, y, linkMenuItems(anchor.href));
  }

  function windowMenu(win: DeskWin, x: number, y: number) {
    openMenu(x, y, windowMenuItems(win, deskW, deskH, { snap: true }));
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

  function shortcutMenu(page: "welcome" | "files" | "download" | "new", x: number, y: number) {
    const { w, h } = metrics();
    if (page === "new") {
      // Straight to a new file, skipping the chooser.
      openMenu(x, y, [
        { label: "New…", icon: "plus", shortcut: "Alt N", action: openNewChooser },
        { separator: true },
        ...[...BLANK_OPTIONS, ...TEMPLATE_OPTIONS].map((option) => ({
          label: option.label,
          icon: option.icon,
          action: () => void createNew(option.id),
        })),
      ]);
      return;
    }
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
    openMenu(x, y, windowMenuItems(item, deskW, deskH, { focus: true, showInFiles: item.kind === "doc" }));
  }

  function openDesktopMenu(x: number, y: number) {
    const { w, h } = metrics();
    openMenu(x, y, [
      { label: "New…", icon: "plus", shortcut: "Alt N", action: openNewChooser },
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
    // A tab blocked by the writer lock offers nothing that could change the desk.
    if (blocked) return;
    if (event.target instanceof Element && event.target.closest(".desk-context-menu")) return;
    const target = event.target as Element;
    const editable = target.closest("input, textarea, [contenteditable='true']") as HTMLElement | null;
    if (editable) { editMenu(editable, event.clientX, event.clientY); return; }

    const iconEl = target.closest(".desk-file-icon") as HTMLElement | null;
    if (iconEl) { showFileMenu(event, iconEl.dataset.docId ?? ""); return; }

    const sponsorEl = target.closest(".desk-sponsor") as HTMLAnchorElement | null;
    if (sponsorEl) {
      openMenu(event.clientX, event.clientY, linkMenuItems(sponsorEl.href, { open: "Open sponsor" }));
      return;
    }

    const shortcutEl = target.closest(".desk-shortcut") as HTMLElement | null;
    if (shortcutEl) {
      const page = shortcutEl.dataset.page as "welcome" | "files" | "download" | "new" | undefined;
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
    if (blocked) return;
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
    if (blocked) return;
    const files = [...(event.dataTransfer?.files ?? [])];
    if (!files.length) return;
    const overWindow = event.target instanceof Element && !!event.target.closest(".desk-window");
    const rect = deskAreaEl?.getBoundingClientRect();
    const point = overWindow || !rect ? null : { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const { w, h } = metrics();
    const mode = overWindow ? "open" : "desktop";
    const result = await importFiles(files, { mode, point, deskW: w, deskH: h });
    showToast(importSummary(result, mode));
  }

  async function exportBackup() {
    if (backupBusy) return;
    backupBusy = true;
    showToast("Packing a workspace backup…");
    try {
      await downloadWorkspaceBackup();
      showToast("Workspace backup saved.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "The workspace backup could not be saved.");
    } finally {
      backupBusy = false;
    }
  }

  async function chooseBackup() {
    if (backupBusy) return;
    closeHelp();
    const files = await selectFiles(".json,application/json", false);
    if (!files.length) return;
    backupBusy = true;
    try {
      pendingBackup = await parseWorkspaceBackup(files[0]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "That backup could not be opened.");
    } finally {
      backupBusy = false;
    }
  }

  async function restoreBackup() {
    if (!pendingBackup || backupBusy || blocked) return;
    backupBusy = true;
    try {
      await restoreWorkspaceBackup(pendingBackup);
      location.reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "The workspace could not be restored.");
      backupBusy = false;
    }
  }

  function cancelImport() {
    pendingBackup = null;
  }

  async function installApp() {
    showToast(await requestInstall());
  }

  function doReset() {
    const { w, h } = metrics();
    closeHelp();
    try {
      resetDesk(w, h);
      showToast("Workspace reset.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "The workspace could not be reset.");
    }
  }

  function selectWallpaper(id: string) {
    setWallpaper(id);
    showToast(`Wallpaper: ${WALLPAPERS.find((item) => item.id === id)?.name ?? "changed"}.`);
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (blocked) return;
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
    if (mod && event.key.toLowerCase() === "s") {
      // Save (⌘S) and Save a Copy (⇧⌘S) for the focused window, even while typing in it.
      event.preventDefault();
      const win = get(windows).find((item) => item.id === get(activeId));
      const doc = win?.docId ? get(docs).find((item) => item.id === win.docId) : undefined;
      if (doc) void runDocCommand(doc, event.shiftKey ? "saveCopy" : "save");
      return;
    }
    if (event.target instanceof Element && event.target.closest("input, textarea, [contenteditable='true']")) return;
    if (event.altKey && event.code === "KeyN") {
      event.preventDefault();
      openNewChooser();
      return;
    }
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
      if (!(await claimDeskWriter())) {
        blocked = true;
        return;
      }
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
  class:blocked
  role="region"
  aria-label="EditFiles desk"
  data-wallpaper={$prefs.wallpaper}
  style={`--desk-wallpaper:url(${wallpaperUrl})`}
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
>
  <a class="desk-skip" href="#desk-active">Skip to open windows</a>

  {#if blocked}
    <div class="desk-lock" role="alertdialog" aria-labelledby="desk-lock-title">
      <p class="desk-kicker">EditFiles</p>
      <h1 id="desk-lock-title">Already open in another tab.</h1>
      <p>Your files are safe. Close the other EditFiles tab, then try again here.</p>
      <button type="button" class="btn-primary" onclick={() => location.reload()}>Try again</button>
    </div>
  {/if}

  {#if !blocked}
  <div class="desk-area" bind:this={deskAreaEl} bind:clientWidth={deskW} bind:clientHeight={deskH} inert={$commandOpen}>
    <main class="desk-surface">
      <nav class="desk-shortcuts" class:covered={shortcutsCovered} aria-label="Desktop">
        <button type="button" class="desk-shortcut" data-page="files" onclick={() => shortcut("files")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg>
          <span>Files</span>
        </button>
        <button type="button" class="desk-shortcut" data-page="new" onclick={openNewChooser}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-plus"></use></svg>
          <span>New</span>
        </button>
        <button type="button" class="desk-shortcut" data-page="download" onclick={() => shortcut("download")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-download"></use></svg>
          <span>Download</span>
        </button>
        <button type="button" class="desk-shortcut" data-page="welcome" onclick={() => shortcut("welcome")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-info"></use></svg>
          <span>Welcome</span>
        </button>
      </nav>

      {#each desktopFiles as entry (entry.docId)}
        <button
          type="button"
          class="desk-file-icon"
          data-doc-id={entry.docId}
          style={`left:${entry.position.x}px;top:${entry.position.y}px`}
          title={`${entry.doc.name}. Shift plus arrow keys moves this icon.`}
          aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown"
          onkeydown={(event) => onIconKeydown(event, entry.docId)}
          onpointerdown={(event) => startIconDrag(event, entry.docId, event.currentTarget as HTMLElement)}
          onclick={(event) => onIconClick(event, entry.docId)}
        >
          <span class="desk-file-art {entry.doc.kind}">
            <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={`#i-${iconFor(entry.doc)}`}></use></svg>
          </span>
          <span class="desk-file-label">{entry.doc.name}</span>
        </button>
      {/each}

      <section class="desk-sponsors" class:covered={sponsorsCovered} aria-label="Sponsored by">
        <div class="desk-sponsors-head">
          <span>Sponsored by</span>
          <span>Our sites</span>
        </div>
        <div class="desk-sponsor-grid">
          {#each SPONSORS as sponsor}
            <a class="desk-sponsor" href={sponsor.url} target="_blank" rel="noopener noreferrer">
              <b>{sponsor.name}</b>
              <span>{sponsor.note}</span>
            </a>
          {/each}
        </div>
      </section>
    </main>

    <div class="desk-windows" id="desk-active" role="region" tabindex="-1" aria-label="Open windows">
      {#each visibleWindows as win (win.id)}
        <DeskWindow win={win} active={win.id === $activeId} deskW={deskW} deskH={deskH} />
      {/each}
    </div>

    {#if dropActive}
      <div class="desk-drop-overlay">
        <div>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-download"></use></svg>
          <b>{dropTitle}</b>
          <span>{dropCopy}</span>
        </div>
      </div>
    {/if}
  </div>

  <nav class="desk-dock" aria-label="Desk" inert={$commandOpen}>
    <button type="button" class="desk-dock-home" title="Show desktop" onclick={showDesktop}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-window"></use></svg>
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
            title={win.title}
          >
            <button type="button" class="desk-dock-focus" aria-current={win.id === $activeId ? "true" : undefined} onclick={() => focusWindow(win.id)}>
              <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={`#i-${win.kind === "page" ? pageIcon(win.page) : docIcon(win.docKind, $docs.find((doc) => doc.id === win.docId)?.ext)}`}></use></svg>
              <span>{win.title}</span>
            </button>
            <button type="button" class="desk-dock-close" aria-label={`Close ${win.title}`} onclick={() => closeWindow(win.id)}>
              <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-close"></use></svg>
            </button>
          </div>
        {/each}
      {/if}
    </div>
    <div class="desk-dock-actions">
      <span class="desk-dock-status">Local only</span>
      <button type="button" class="desk-dock-btn" aria-label="Files" onclick={() => shortcut("files")}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg><span>Files</span>
      </button>
      <button type="button" class="desk-dock-btn icon-only" title="Download EditFiles" aria-label="Download EditFiles" onclick={() => shortcut("download")}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-download"></use></svg>
      </button>
      <button type="button" class="desk-dock-btn icon-only" title="Switch appearance" aria-label={$prefs.theme === "dark" ? "Use light appearance" : "Use dark appearance"} onclick={toggleTheme}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={$prefs.theme === "dark" ? "#i-sun" : "#i-moon"}></use></svg>
      </button>
      <button type="button" class="desk-dock-btn icon-only" title="Help" aria-label="Help" onclick={openHelp}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-help"></use></svg>
      </button>
    </div>
  </nav>

  <CommandPalette items={commandItems} />
  {#if $newOpen}
    <NewChooser onCreate={(choice) => void createNew(choice)} onClose={() => newOpen.set(false)} />
  {/if}
  {/if}
</div>

{#if !blocked}
<ContextMenu />

<DeskDialog open={$helpOpen} title="EditFiles" onClose={closeHelp}>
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
  <div class="desk-backup-actions">
    <button type="button" class="btn-outline" disabled={backupBusy} onclick={exportBackup}>Export a backup</button>
    <button type="button" class="btn-outline" disabled={backupBusy} onclick={chooseBackup}>Restore a backup…</button>
  </div>
  <p class="desk-note">A backup keeps your files, edits, layout and desktop icons in one file you can move to another browser.</p>
  <h3>Shortcuts</h3>
  <p><kbd>⌘K</kbd> commands · <kbd>⌘F</kbd> find in PDF · <kbd>⌘P</kbd> print PDF · <kbd>Alt W</kbd> close focused · <kbd>Alt M</kbd> minimize focused · <kbd>Shift F10</kbd> menu on a control</p>
  <p class="desk-note">On a touch screen, press and hold for the same menu. PDF, image, table, text, document, archive, video and audio files open here.</p>

  <svelte:fragment slot="actions">
    <button type="button" class="btn-outline" onclick={() => { closeHelp(); openWallpaperPicker(); }}>Wallpaper…</button>
    <button type="button" class="btn-outline" onclick={doReset}>Reset desk</button>
    <button type="button" class="btn-primary" onclick={closeHelp}>Done</button>
  </svelte:fragment>
</DeskDialog>

<DeskDialog open={pendingBackup !== null} title="Restore workspace" onClose={cancelImport}>
  <p class="desk-kicker">Backup</p>
  <h2>Replace this workspace?</h2>
  <p class="desk-lede">This restores {pendingBackup?.docs.length ?? 0} file{(pendingBackup?.docs.length ?? 0) === 1 ? "" : "s"} and {pendingBackup?.workspace.windows.length ?? 0} open window{(pendingBackup?.workspace.windows.length ?? 0) === 1 ? "" : "s"} from the backup. Files already in this browser will be replaced.</p>
  <p class="desk-note">The backup is kept where you chose it. Nothing is uploaded.</p>

  <svelte:fragment slot="actions">
    <button type="button" class="btn-outline" onclick={cancelImport}>Cancel</button>
    <button type="button" class="btn-primary" disabled={backupBusy} onclick={restoreBackup}>{backupBusy ? "Restoring…" : "Replace workspace"}</button>
  </svelte:fragment>
</DeskDialog>

<DeskDialog open={$wallpaperOpen} title="Wallpaper" extraClass="desk-wallpaper-dialog" onClose={closeWallpaperPicker}>
  <p class="desk-kicker">Background</p>
  <h2>Choose a desk background.</h2>
  <div class="desk-wallpaper-grid">
    {#each WALLPAPERS as wallpaper}
      <button type="button" class:selected={$prefs.wallpaper === wallpaper.id} onclick={() => selectWallpaper(wallpaper.id)}>
        <span style={`background-image:url(${wallpaperFile(wallpaper.id, $prefs.theme, true)})`}></span>
        <b>{wallpaper.name}</b>
      </button>
    {/each}
  </div>

  <svelte:fragment slot="actions">
    <button type="button" class="btn-primary" onclick={closeWallpaperPicker}>Done</button>
  </svelte:fragment>
</DeskDialog>

{/if}

{#if $toast}
  <div
    class="desk-toast"
    class:has-actions={$toast.actions.length > 0}
    role="status"
    onmouseenter={() => holdToast(true)}
    onmouseleave={() => holdToast(false)}
    onfocusin={() => holdToast(true)}
    onfocusout={() => holdToast(false)}
  >
    <span>{$toast.message}</span>
    {#if $toast.actions.length}
      <span class="desk-toast-actions">
        {#each $toast.actions as action (action.label)}
          <button type="button" onclick={() => runToastAction(action)}>{action.label}</button>
        {/each}
      </span>
    {/if}
  </div>
{/if}


<style>
  .desk-backup-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
  .desk-backup-actions .btn-outline { height: 34px; font-size: 12px; }
</style>
