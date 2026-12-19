<script lang="ts">
  import { onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import type { DeskWin, Doc, Point } from "./types";
  import { SPONSORS, WALLPAPERS, wallpaperFile } from "./sponsors";
  import {
    docs, windows, icons, activeId, prefs, deskMode,
    initDesk, setDeskMetrics, openDoc, openPage, closeWindow, minimizeWindow,
    placeIcon, showDesktop, clearDesktop, arrangeIcons,
    setWallpaper, setAppearance, followSystemTheme, focusWindow, persistWorkspace,
    tileWindows, cascadeWindows, claimDeskWriter, takeOverDeskWriter, LOST_WRITER_EVENT,
  } from "./state";
  import { ACTIONS, APPEARANCE, APPEARANCE_MENU, PLACES, workspaceName } from "../vocabulary.ts";
  import { sizesHelp } from "../limits.ts";
  import { fileMenuItems, newMenuItems, removeFromDesktop, renameFile } from "./fileActions";
  import PromptDialog from "../PromptDialog.svelte";
  import { cancelImportJob, dropFiles, importJob, runImport, selectFiles } from "./files";
  import { ACCEPT_ATTRIBUTE } from "./fileTypes";
  import JobStatus from "../workspaces/JobStatus.svelte";
  import { docIcon, formatBytes, pageIcon } from "./labels";
  import { isStandalone, requestInstall } from "./pwa";
  import {
    downloadWorkspaceBackup,
    parseWorkspaceBackup,
    restoreWorkspaceBackup,
    type WorkspaceBackup,
  } from "./backup";
  import { requestPersistentStorage, storageEstimate } from "./storage";
  import { closeMenu, openMenu, type MenuItem } from "./menu";
  import { editMenuItems } from "./editMenu";
  import { runDocCommand } from "./commands";
  import { transformsFor } from "../workspaces/transforms";
  import { createFromClipboard, createNew, openNewChooser } from "./create";
  import NewChooser from "../NewChooser.svelte";
  import { linkMenuItems, windowMenuItems } from "./menus";
  import {
    newOpen, commandOpen, helpOpen, helpTopic, wallpaperOpen, settingsOpen, deskPrompt, deskConfirm, askConfirm,
    toast, showToast, holdToast, runToastAction, openHelp, closeHelp, openWallpaperPicker, closeWallpaperPicker,
  } from "./ui";
  import ContextMenu from "../ContextMenu.svelte";
  import DeskWindow from "./DeskWindow.svelte";
  import CommandPalette from "./CommandPalette.svelte";
  import DeskDialog from "./DeskDialog.svelte";
  import { reportError, sanitizeToken, trackEvent } from "./telemetry";
  import { TEXT_READ_ONLY_KEY } from "../workspaces/text/textFormat";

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
  let textReadOnly = false;
  $: if ($settingsOpen && typeof localStorage !== "undefined") {
    textReadOnly = localStorage.getItem(TEXT_READ_ONLY_KEY) === "1";
  }
  function setTextReadOnly(next: boolean) {
    textReadOnly = next;
    try {
      if (next) localStorage.setItem(TEXT_READ_ONLY_KEY, "1");
      else localStorage.removeItem(TEXT_READ_ONLY_KEY);
    } catch {
      // Storage unavailable.
    }
  }
  let backupJob: { active: boolean; label: string; done: number; total?: number } = { active: false, label: "", done: 0 };
  let backupController: AbortController | null = null;
  let storageText = "Checking this browser’s storage…";
  /** Selected desktop icons, by doc id. */
  let selected = new Set<string>();
  /** The pointer type of the last press, so a touch tap opens an icon in one go. */
  let lastPointer = "mouse";
  /** Phone: the "Windows (n)" sheet (docs/VISUAL_AUDIT.md 2.1 §3.3). */
  let switcherOpen = false;
  let switcherButton: HTMLButtonElement | undefined;
  let sheetEl: HTMLDivElement | undefined;
  let dockWindowsEl: HTMLDivElement | undefined;
  let fadeStart = false;
  let fadeEnd = false;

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
  $: wide = $deskMode === "wide";
  $: phone = $deskMode === "phone";
  /** Compact and phone show one window at a time: the top one. */
  $: topId = visibleWindows.at(-1)?.id;
  // A filled window covers everything on a compact or phone desk.
  $: shortcutsCovered = !wide ? visibleWindows.length > 0 : $windows.some((win) => {
    if (win.minimized) return false;
    const bounds = win.bounds;
    return bounds.x < 112 && bounds.y < 300 && bounds.x + bounds.w > 20 && bounds.y + bounds.h > 24;
  });
  $: sponsorsCovered = !wide ? visibleWindows.length > 0 :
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
  /** Phone: icons flow into a centred grid in desktop reading order. Saved positions stay untouched. */
  $: launcherFiles = [...desktopFiles].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  $: shownFiles = phone ? launcherFiles : desktopFiles;
  /** Compact: icons are clamped where they are drawn; nothing is written back. */
  function displayPos(position: Point): Point {
    if (wide) return position;
    return {
      x: Math.min(Math.max(position.x, 112), Math.max(112, deskW - 100)),
      y: Math.min(Math.max(position.y, 24), Math.max(24, deskH - 116)),
    };
  }
  $: if (!phone && switcherOpen) switcherOpen = false;
  $: if (switcherOpen && !$windows.length) closeSwitcher(false);
  $: sheetWindows = [...$windows].sort((a, b) => b.z - a.z);
  // Keep the active dock chip in view.
  $: if ($activeId && dockWindowsEl) {
    const id = $activeId;
    void tick().then(() => {
      dockWindowsEl?.querySelector(`.desk-dock-item[data-win-id="${id}"]`)?.scrollIntoView({ inline: "nearest", block: "nearest" });
      updateDockFade();
    });
  }
  $: if (dockWindowsEl && ($windows.length || deskW)) void tick().then(updateDockFade);
  // The front window's Transform items, by name ("Remove Empty Rows").
  $: frontDoc = (() => {
    const win = $windows.find((item) => item.id === $activeId);
    return win?.docId ? $docs.find((item) => item.id === win.docId) : undefined;
  })();
  $: transformItems = frontDoc
    ? transformsFor(frontDoc.kind, frontDoc.ext).map((def) => ({
        label: def.label.replace(/…$/, ""),
        icon: "wand",
        hint: PLACES.transform,
        run: () => void runDocCommand(frontDoc!, `transform:${def.id}`),
      }))
    : [];
  $: frontActions = frontDoc
    ? [
        ...(frontDoc.kind === "text" || frontDoc.kind === "document"
          ? [{ label: ACTIONS.copyAllText, icon: "copy", hint: frontDoc.kind === "text" ? "⇧⌘C" : undefined, run: () => void runDocCommand(frontDoc!, "copyAll") }]
          : frontDoc.kind === "image"
            ? [{ label: ACTIONS.copyImage, icon: "copy", hint: "⌘C", run: () => void runDocCommand(frontDoc!, "copyAll") }]
            : frontDoc.kind === "table"
              ? [{ label: ACTIONS.copyTable, icon: "copy", run: () => void runDocCommand(frontDoc!, "copyAll") }]
              : []),
        ...(frontDoc.kind === "text"
          ? [{ label: ACTIONS.goToLine, hint: "⌥⌘G", run: () => void runDocCommand(frontDoc!, "goToLine") }]
          : []),
      ]
    : [];
  $: commandItems = [
    ...frontActions,
    ...transformItems,
    { label: PLACES.files, icon: "folder", run: () => shortcut("files") },
    { label: ACTIONS.open, icon: "open", hint: "⌘O", run: () => void addFiles("open") },
    { label: "Add Files to Desktop…", run: () => void addFiles("desktop") },
    { label: ACTIONS.new, icon: "plus", hint: "Alt N", run: openNewChooser },
    { label: ACTIONS.newFromClipboard, icon: "clipboard-text", hint: "⇧⌘V", run: () => void createFromClipboard() },
    { label: PLACES.templates, icon: "layout", run: () => shortcut("generator") },
    { label: ACTIONS.batch, icon: "stack", run: () => shortcut("batch") },
    { label: "Show Desktop", icon: "window", run: showDesktop },
    ...(wide
      ? [
          { label: "Tile Windows", run: tile },
          { label: "Cascade Windows", run: () => cascadeWindows(deskW, deskH) },
        ]
      : []),
    { label: "Wallpaper…", icon: "image", run: openWallpaperPicker },
    { label: `${APPEARANCE.label}: ${APPEARANCE_MENU.system}`, run: () => setAppearance("system") },
    { label: `${APPEARANCE.label}: ${APPEARANCE.light}`, icon: "sun", run: () => setAppearance("light") },
    { label: `${APPEARANCE.label}: ${APPEARANCE.dark}`, icon: "moon", run: () => setAppearance("dark") },
    { label: PLACES.settings, icon: "sliders", run: () => settingsOpen.set(true) },
    { label: ACTIONS.backUp, icon: "download", run: exportBackup },
    { label: ACTIONS.restore, icon: "open", run: chooseBackup },
    ...(!isStandalone() ? [{ label: "Install EditFiles", icon: "install", run: installApp }] : []),
    { label: "Get the Mac App", run: () => shortcut("download") },
    { label: PLACES.help, icon: "help", hint: "?", run: () => openHelp() },
    ...$docs.map((doc) => ({ label: doc.name, icon: docIcon(doc.kind, doc.ext), hint: "File", run: () => openFile(doc.id) })),
  ];

  $: if ($helpOpen) void readStorage();

  const HELP_TOPICS = [
    { id: "start", label: "Getting started" },
    { id: "desktop", label: "Desktop" },
    { id: "files", label: "Files" },
    { id: "windows", label: "Windows" },
    { id: "batch", label: "Batch" },
    { id: "storage", label: "Storage" },
    { id: "sizes", label: "File sizes" },
    { id: "keys", label: "Keyboard" },
  ];
  let helpSection = "start";
  // A window's kind opens Help at "Working in a window"; Files and Batch at their own topic.
  $: if ($helpOpen) helpSection = helpSectionFor($helpTopic);
  function helpSectionFor(topic: string | null): string {
    if (!topic) return "start";
    if (HELP_TOPICS.some((item) => item.id === topic)) return topic;
    if (topic === "welcome" || topic === "download" || topic === "generator") return "start";
    return "windows";
  }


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

  function docById(docId: string): Doc | undefined {
    return $docs.find((doc) => doc.id === docId);
  }

  function selectedDocs(): Doc[] {
    return [...selected].map(docById).filter((doc): doc is Doc => !!doc);
  }

  function onIconKeydown(event: KeyboardEvent, docId: string) {
    const doc = docById(docId);
    if (event.key === "Enter" && doc) {
      event.preventDefault();
      openFile(docId);
      return;
    }
    if ((event.key === "Delete" || event.key === "Backspace") && doc) {
      event.preventDefault();
      const list = selected.has(docId) ? selectedDocs() : [doc];
      for (const item of list) removeFromDesktop(item);
      selected = new Set();
      return;
    }
    if (event.key === "F2" && doc) {
      event.preventDefault();
      renameFile(doc);
      return;
    }
    if (!event.shiftKey || phone) return;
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

  /** Click selects (Shift or ⌘ adds to the selection); a touch tap opens. */
  function onIconClick(event: MouseEvent, docId: string) {
    const button = event.currentTarget as HTMLElement;
    if (button.dataset.suppress === "1") {
      event.preventDefault();
      return;
    }
    if (lastPointer === "touch") {
      openFile(docId);
      return;
    }
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      const next = new Set(selected);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      selected = next;
      return;
    }
    selected = new Set([docId]);
  }

  function onSurfaceClick(event: MouseEvent) {
    if (event.target instanceof Element && event.target.closest(".desk-file-icon, .desk-shortcut, .desk-sponsor")) return;
    selected = new Set();
  }

  function startIconDrag(event: PointerEvent, docId: string, button: HTMLElement) {
    lastPointer = event.pointerType;
    // Phone icons sit in a grid: a touch long press opens the icon menu instead.
    if (event.button !== 0 || phone) return;
    event.preventDefault();
    button.focus();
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
    const doc = docById(docId);
    if (!doc) return;
    if (!selected.has(docId)) selected = new Set([docId]);
    openMenu(event.clientX, event.clientY, fileMenuItems(doc));
  }

  function editMenu(target: HTMLElement, x: number, y: number) {
    openMenu(x, y, editMenuItems(target));
  }

  function linkMenu(anchor: HTMLAnchorElement, x: number, y: number) {
    openMenu(x, y, linkMenuItems(anchor.href));
  }

  function windowMenu(win: DeskWin, x: number, y: number) {
    openMenu(x, y, windowMenuItems(win, deskW, deskH, { snap: true, compact: !wide }));
  }

  /** Rails, footers and toolbars of a document window: the file menu without Open (2.11 §5). */
  function docMenu(win: DeskWin, x: number, y: number) {
    const doc = win.docId ? docById(win.docId) : undefined;
    if (!doc) return;
    openMenu(x, y, fileMenuItems(doc, { open: false }));
  }

  function pageMenu(win: DeskWin, x: number, y: number) {
    openMenu(x, y, [
      ...(win.page === "files"
        ? [
            { label: ACTIONS.open, icon: "open", action: () => void addFiles("open") },
            { label: "Add Files to Desktop…", action: () => void addFiles("desktop") },
            { separator: true },
          ]
        : []),
      { label: PLACES.help, icon: "help", action: () => openHelp(win.page ?? null) },
    ]);
  }

  function shortcutMenu(page: "files" | "new" | "batch", x: number, y: number) {
    const { w, h } = metrics();
    if (page === "new") {
      // Straight to a new file, skipping the chooser.
      openMenu(x, y, newMenuItems());
      return;
    }
    if (page === "files") {
      openMenu(x, y, [
        { label: ACTIONS.openFile, action: () => openPage("files", w, h) },
        { label: ACTIONS.open, icon: "open", action: () => void addFiles("open") },
        { label: "Add Files to Desktop…", action: () => void addFiles("desktop") },
      ]);
      return;
    }
    openMenu(x, y, [
      { label: ACTIONS.openFile, action: () => openPage("batch", w, h) },
      { label: PLACES.help, icon: "help", action: () => openHelp("batch") },
    ]);
  }

  function tile() {
    if (!tileWindows(deskW, deskH)) showToast("Too many windows to tile at this size. Use Cascade instead.");
  }

  function appearanceItems(): MenuItem[] {
    const current = $prefs.appearance;
    return (["system", "light", "dark"] as const).map((value) => ({
      label: APPEARANCE_MENU[value],
      role: "radio" as const,
      checked: current === value,
      action: () => setAppearance(value),
    }));
  }

  function dockChipMenu(item: DeskWin, x: number, y: number) {
    openMenu(x, y, windowMenuItems(item, deskW, deskH, { focus: true, compact: !wide, showInFiles: item.kind === "doc" }));
  }

  /** Desktop background, 3 groups (2.11 §7). */
  function openDesktopMenu(x: number, y: number) {
    const { w, h } = metrics();
    openMenu(x, y, [
      ...newMenuItems().slice(0, 1),
      { label: ACTIONS.open, icon: "open", shortcut: "⌘O", action: () => void addFiles("open") },
      { label: "Add Files to Desktop…", action: () => void addFiles("desktop") },
      { separator: true },
      { label: "Clean Up", action: () => arrangeIcons("cleanup", w, h) },
      {
        label: "Sort Icons By",
        items: [
          { label: "Name", action: () => arrangeIcons("name", w, h) },
          { label: "Kind", action: () => arrangeIcons("kind", w, h) },
          { label: "Date", action: () => arrangeIcons("date", w, h) },
        ],
      },
      ...(wide
        ? [
            { label: "Tile Windows", action: tile },
            { label: "Cascade Windows", action: () => cascadeWindows(w, h) },
          ]
        : []),
      { label: "Show Desktop", icon: "window", action: showDesktop },
      { separator: true },
      { label: "Wallpaper…", icon: "image", action: openWallpaperPicker },
      { label: APPEARANCE.label, items: appearanceItems() },
      { label: PLACES.help, icon: "help", action: () => openHelp() },
    ]);
  }

  /** Dock bar: Files · Show Desktop · — · Settings · Get the Mac App · Help. */
  function dockMenu(x: number, y: number) {
    const { w, h } = metrics();
    openMenu(x, y, [
      { label: PLACES.files, icon: "folder", action: () => openPage("files", w, h) },
      { label: "Show Desktop", icon: "window", action: showDesktop },
      { separator: true },
      { label: PLACES.settings, icon: "sliders", action: () => settingsOpen.set(true) },
      { label: "Get the Mac App", action: () => openPage("download", w, h) },
      { label: PLACES.help, icon: "help", action: () => openHelp() },
    ]);
  }

  /** Bring a window forward; on a compact or phone desk, move focus into it so it is announced. */
  function switchTo(id: string) {
    focusWindow(id);
    if (wide) return;
    void tick().then(() => document.querySelector<HTMLElement>(`[data-win-id="${id}"] .desk-shell`)?.focus());
  }

  function openSwitcher() {
    closeMenu();
    switcherOpen = true;
    void tick().then(() => {
      const rows = sheetEl?.querySelectorAll<HTMLButtonElement>(".desk-sheet-row");
      (sheetEl?.querySelector<HTMLButtonElement>('.desk-sheet-row[aria-current="true"]') ?? rows?.[0])?.focus();
    });
  }

  function closeSwitcher(restore = true) {
    switcherOpen = false;
    if (restore) void tick().then(() => switcherButton?.focus());
  }

  function pickFromSheet(id: string) {
    switcherOpen = false;
    switchTo(id);
  }

  function onSheetKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSwitcher();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...(sheetEl?.querySelectorAll<HTMLButtonElement>(".desk-sheet-row") ?? [])];
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    event.preventDefault();
    rows[(index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
  }

  function sheetRowMenu(event: MouseEvent, win: DeskWin) {
    event.preventDefault();
    event.stopPropagation();
    openMenu(event.clientX, event.clientY, windowMenuItems(win, deskW, deskH, { focus: true, compact: true, showInFiles: win.kind === "doc" }));
  }

  function updateDockFade() {
    const el = dockWindowsEl;
    if (!el) return;
    fadeStart = el.scrollLeft > 1;
    fadeEnd = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  }

  /** The skip link lands on the window layer; forward focus to the active window's title bar. */
  function onWindowsFocus(event: FocusEvent) {
    if (event.target !== event.currentTarget) return;
    const id = get(activeId) ?? visibleWindows.at(-1)?.id;
    const shell = id ? document.querySelector<HTMLElement>(`[data-win-id="${id}"] .desk-shell`) : null;
    shell?.focus();
  }

  function winIcon(win: DeskWin): string {
    return win.kind === "page" ? pageIcon(win.page) : docIcon(win.docKind, $docs.find((doc) => doc.id === win.docId)?.ext);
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
      const page = shortcutEl.dataset.page as "files" | "new" | "batch" | undefined;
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

    if (target.closest(".desk-dock-switcher")) {
      // The switcher's own menu: the dock menu (it never offers Tile or Cascade).
      dockMenu(event.clientX, event.clientY);
      return;
    }
    if (target.closest(".desk-dock")) { dockMenu(event.clientX, event.clientY); return; }
    if (target.closest(".desk-sheet")) return;
    if (target.closest(".desk-dialog")) { openMenu(event.clientX, event.clientY, [{ label: "Close", icon: "close", action: () => { closeHelp(); closeWallpaperPicker(); settingsOpen.set(false); } }]); return; }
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
    const picked = event.dataTransfer ? await dropFiles(event.dataTransfer) : [];
    if (!picked.length) return;
    const overWindow = event.target instanceof Element && !!event.target.closest(".desk-window");
    const rect = deskAreaEl?.getBoundingClientRect();
    const point = overWindow || !rect ? null : { x: event.clientX - rect.left, y: event.clientY - rect.top };
    await runImport(
      picked.map((item) => item.file),
      overWindow ? "open" : "desktop",
      point,
      picked.map((item) => item.handle),
    );
  }

  /** Open… and Add Files to Desktop…: choose files, then copy them in. */
  async function addFiles(mode: "open" | "desktop", point: Point | null = null) {
    const files = await selectFiles(ACCEPT_ATTRIBUTE, true);
    if (!files.length) return;
    await runImport(files, mode, point);
  }

  async function exportBackup() {
    if (backupBusy) return;
    backupBusy = true;
    const controller = new AbortController();
    backupController = controller;
    backupJob = { active: true, label: "Making the backup…", done: 0 };
    try {
      await downloadWorkspaceBackup({
        signal: controller.signal,
        onProgress: (progress) => { backupJob = { active: true, ...progress }; },
      });
      trackEvent("backup_action", "export");
      showToast("Backup saved. Keep it somewhere safe.");
    } catch (err) {
      if ((err as { name?: string } | null)?.name === "AbortError") showToast("Cancelled. Nothing was written.");
      else {
        reportError(err, { subsystem: "backup", operation: "export" });
        showToast(err instanceof Error ? err.message : "The workspace backup could not be saved.");
      }
    } finally {
      backupBusy = false;
      backupController = null;
      backupJob = { active: false, label: "", done: 0 };
    }
  }

  async function chooseBackup() {
    if (backupBusy) return;
    closeHelp();
    const files = await selectFiles(".json,.editfiles-backup,application/json,application/zip", false);
    if (!files.length) return;
    backupBusy = true;
    try {
      pendingBackup = await parseWorkspaceBackup(files[0]);
    } catch (err) {
      reportError(err, { subsystem: "backup", operation: "parse" });
      showToast(err instanceof Error ? err.message : "That backup could not be opened.");
    } finally {
      backupBusy = false;
    }
  }

  async function restoreBackup() {
    if (!pendingBackup || backupBusy || blocked) return;
    backupBusy = true;
    const controller = new AbortController();
    backupController = controller;
    backupJob = { active: true, label: "Restoring the workspace…", done: 0 };
    try {
      const version = pendingBackup.format === "editfiles-backup" ? "restore_v2" : "restore_v1";
      await restoreWorkspaceBackup(pendingBackup, {
        signal: controller.signal,
        onProgress: (progress) => { backupJob = { active: true, ...progress }; },
      });
      trackEvent("backup_action", version);
      location.reload();
    } catch (err) {
      if ((err as { name?: string } | null)?.name === "AbortError") showToast("Cancelled. The workspace was not changed.");
      else {
        reportError(err, { subsystem: "backup", operation: "restore" });
        showToast(err instanceof Error ? err.message : "The workspace could not be restored.");
      }
      backupBusy = false;
      backupController = null;
      backupJob = { active: false, label: "", done: 0 };
    }
  }

  function cancelBackupJob() {
    backupController?.abort();
  }

  function cancelImport() {
    pendingBackup = null;
  }

  async function installApp() {
    showToast(await requestInstall());
  }

  function confirmClearDesktop() {
    settingsOpen.set(false);
    askConfirm({
      title: "Clear desktop",
      message: "Close every window and remove every icon from the desktop? Your files stay in Files.",
      confirm: "Clear desktop",
      run: () => {
        clearDesktop();
        showToast("Desktop cleared. Your files are still in Files.");
      },
    });
  }

  async function useHere() {
    if (!(await takeOverDeskWriter())) {
      showToast("EditFiles could not take over from the other tab. Close it, then try again.");
      return;
    }
    blocked = false;
    await tick();
    const { w, h } = metrics();
    await initDesk(w, h);
  }

  function focusedDoc(): Doc | undefined {
    const win = get(windows).find((item) => item.id === get(activeId));
    return win?.docId ? get(docs).find((item) => item.id === win.docId) : undefined;
  }

  function selectWallpaper(id: string) {
    setWallpaper(id);
    showToast(`Wallpaper: ${WALLPAPERS.find((item) => item.id === id)?.name ?? "changed"}.`);
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (blocked) return;
    if (event.key === "Escape" && get(importJob).active) {
      cancelImportJob();
      return;
    }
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
        trackEvent("command_palette", "open");
      }
      return;
    }
    if (mod && event.key.toLowerCase() === "s") {
      // Save (⌘S) and Save a Copy (⇧⌘S) for the focused window, even while typing in it.
      event.preventDefault();
      const doc = focusedDoc();
      if (doc) void runDocCommand(doc, event.shiftKey ? "saveCopy" : "save");
      return;
    }
    if (mod && !event.shiftKey && event.key.toLowerCase() === "o") {
      event.preventDefault();
      void addFiles("open");
      return;
    }
    if (event.target instanceof Element && event.target.closest("input, textarea, [contenteditable='true']")) return;
    if (mod && event.shiftKey && event.key.toLowerCase() === "v") {
      event.preventDefault();
      void createFromClipboard();
      return;
    }
    if (event.altKey && event.code === "KeyN") {
      event.preventDefault();
      openNewChooser();
      return;
    }
    if (event.key === "?" && !mod) {
      event.preventDefault();
      const win = get(windows).find((item) => item.id === get(activeId));
      openHelp(win ? (win.kind === "page" ? win.page ?? null : win.docKind ?? null) : null);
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
        trackEvent("desk_boot", "blocked");
        return;
      }
      try {
        await initDesk(w, h);
        trackEvent("desk_boot", isStandalone() ? "standalone" : get(deskMode));
      } catch (err) {
        reportError(err, { subsystem: "boot", operation: "init_desk" });
        throw err;
      }
      const requested = new URLSearchParams(location.search).get("open");
      if (requested === "files" || requested === "download" || requested === "welcome" || requested === "batch") {
        openPage(requested, w, h);
        history.replaceState(null, "", location.pathname);
      }
    })();
    const stopTheme = followSystemTheme();
    // Another tab took over: stop writing here and offer to take it back.
    const onLostWriter = () => { blocked = true; };
    window.addEventListener(LOST_WRITER_EVENT, onLostWriter);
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
      stopTheme();
      window.removeEventListener(LOST_WRITER_EVENT, onLostWriter);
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
  data-desk-mode={$deskMode}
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
      <h1 id="desk-lock-title">EditFiles is open in another tab.</h1>
      <p>Your files are safe. EditFiles works in one tab at a time, so the other tab keeps the files until you move here.</p>
      <button type="button" class="btn-primary" onclick={() => void useHere()}>Use EditFiles here</button>
    </div>
  {/if}

  {#if !blocked}
  <div class="desk-area" bind:this={deskAreaEl} bind:clientWidth={deskW} bind:clientHeight={deskH} inert={$commandOpen}>
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_element_interactions -->
    <main class="desk-surface" onclick={onSurfaceClick}>
      <nav class="desk-shortcuts" class:covered={shortcutsCovered} aria-label="Desktop">
        <button type="button" class="desk-shortcut" data-page="files" onclick={() => shortcut("files")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg>
          <span>Files</span>
        </button>
        <button type="button" class="desk-shortcut" data-page="new" onclick={openNewChooser}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-plus"></use></svg>
          <span>New</span>
        </button>
        <button type="button" class="desk-shortcut" data-page="batch" onclick={() => shortcut("batch")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-stack"></use></svg>
          <span>Batch</span>
        </button>
      </nav>

      {#each shownFiles as entry (entry.docId)}
        <button
          type="button"
          class="desk-file-icon"
          class:selected={selected.has(entry.docId)}
          aria-pressed={selected.has(entry.docId)}
          data-doc-id={entry.docId}
          style={phone ? undefined : `left:${displayPos(entry.position).x}px;top:${displayPos(entry.position).y}px`}
          title={`${entry.doc.name}. Double-click or Enter opens it.`}
          aria-keyshortcuts="Enter F2 Delete Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown"
          ondblclick={() => openFile(entry.docId)}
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
          <span>Sites we make</span>
        </div>
        <div class="desk-sponsor-grid">
          {#each SPONSORS as sponsor}
            <a
              class="desk-sponsor"
              href={sponsor.url}
              target="_blank"
              rel="noopener noreferrer"
              data-press={`sponsor-${sanitizeToken(sponsor.name) ?? "link"}`}
            >
              <b>{sponsor.name}</b>
              <span>{sponsor.note}</span>
            </a>
          {/each}
        </div>
      </section>
    </main>

    <div class="desk-windows" id="desk-active" role="region" tabindex="-1" aria-label="Open windows" onfocus={onWindowsFocus}>
      {#each visibleWindows as win (win.id)}
        <DeskWindow
          win={win}
          active={win.id === $activeId}
          deskW={deskW}
          deskH={deskH}
          mode={$deskMode}
          covered={!wide && win.id !== topId}
        />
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
      <span>Desktop</span>
    </button>
    <button type="button" class="desk-dock-btn" onclick={() => shortcut("files")}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg><span>{PLACES.files}</span>
    </button>
    <button type="button" class="desk-dock-btn" aria-keyshortcuts="Meta+K" onclick={() => { closeMenu(); commandOpen.set(true); }}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-search"></use></svg><span>{PLACES.search}</span><kbd>⌘K</kbd>
    </button>
    <span class="desk-dock-divider"></span>
    <div
      class="desk-dock-windows"
      class:fade-start={!phone && fadeStart}
      class:fade-end={!phone && fadeEnd}
      bind:this={dockWindowsEl}
      onscroll={updateDockFade}
    >
      {#if phone}
        {#if $windows.length}
          <button
            type="button"
            class="desk-dock-btn desk-dock-switcher"
            bind:this={switcherButton}
            aria-haspopup="dialog"
            aria-expanded={switcherOpen}
            aria-label={`Windows, ${$windows.length} open`}
            onclick={() => (switcherOpen ? closeSwitcher() : openSwitcher())}
          >
            <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-window"></use></svg>
            <span>Windows</span>
            <span class="desk-dock-count">{$windows.length}</span>
          </button>
        {/if}
      {:else if !$windows.length}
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
            <button type="button" class="desk-dock-focus" aria-current={win.id === $activeId ? "true" : undefined} onclick={() => switchTo(win.id)}>
              <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={`#i-${winIcon(win)}`}></use></svg>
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
      <button type="button" class="desk-dock-btn desk-dock-status" title="Where your files are kept" onclick={() => openHelp("storage")}>Stored in this browser</button>
      <button type="button" class="desk-dock-btn icon-only" title={PLACES.settings} aria-label={PLACES.settings} onclick={() => settingsOpen.set(true)}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-sliders"></use></svg>
      </button>
      <button type="button" class="desk-dock-btn icon-only" title={PLACES.help} aria-label={PLACES.help} onclick={() => openHelp()}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-help"></use></svg>
      </button>
    </div>
  </nav>

  {#if switcherOpen}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="desk-sheet-scrim" onclick={() => closeSwitcher()}></div>
    <div
      class="desk-sheet"
      bind:this={sheetEl}
      role="dialog"
      aria-modal="true"
      aria-label="Open windows"
      tabindex="-1"
      onkeydown={onSheetKeydown}
    >
      <div class="desk-sheet-head">
        <b>Windows <span class="desk-dock-count">{$windows.length}</span></b>
        <button type="button" class="desk-sheet-close" aria-label="Close" onclick={() => closeSwitcher()}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-close"></use></svg>
        </button>
      </div>
      <div class="desk-sheet-list">
        {#each sheetWindows as win (win.id)}
          <div class="desk-sheet-item" class:active={win.id === $activeId && !win.minimized}>
            <button
              type="button"
              class="desk-sheet-row"
              aria-current={win.id === $activeId && !win.minimized ? "true" : undefined}
              onclick={() => pickFromSheet(win.id)}
              oncontextmenu={(event) => sheetRowMenu(event, win)}
            >
              <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={`#i-${winIcon(win)}`}></use></svg>
              <span class="desk-sheet-text">
                <b>{win.title}</b>
                <span>{win.minimized ? "Minimized" : win.kind === "page" ? win.title : workspaceName(win.docKind)}</span>
              </span>
            </button>
            <button type="button" class="desk-sheet-close" aria-label={`Close ${win.title}`} onclick={() => closeWindow(win.id)}>
              <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-close"></use></svg>
            </button>
          </div>
        {/each}
      </div>
    </div>
  {/if}

  <CommandPalette items={commandItems} />
  {#if $newOpen}
    <NewChooser onCreate={(choice) => void createNew(choice)} onClipboard={() => void createFromClipboard()} onClose={() => newOpen.set(false)} />
  {/if}
  {/if}
</div>

{#if !blocked}
<ContextMenu />

<DeskDialog open={$helpOpen} title={PLACES.help} extraClass="desk-help-dialog" onClose={closeHelp}>
  <h2>Edit and convert files in this browser.</h2>
  <nav class="desk-help-topics topic-list" aria-label="Help topics">
    {#each HELP_TOPICS as topic (topic.id)}
      <button type="button" class:current={helpSection === topic.id} aria-current={helpSection === topic.id ? "true" : undefined} onclick={() => (helpSection = topic.id)}>{topic.label}</button>
    {/each}
  </nav>

  {#if helpSection === "start"}
    <h3>Getting started</h3>
    <ul>
      <li><b>{PLACES.files}</b> lists every file in EditFiles. Double-click one to open it in a window.</li>
      <li><b>{ACTIONS.open}</b> <kbd>⌘O</kbd> brings files from your computer into EditFiles and opens them.</li>
      <li><b>{ACTIONS.new}</b> <kbd>Alt N</kbd> makes a blank file or starts from a template.</li>
      <li><b>{PLACES.search}</b> <kbd>⌘K</kbd> finds any command or file.</li>
    </ul>
  {:else if helpSection === "desktop"}
    <h3>The desktop</h3>
    <ul>
      <li>Drop files on the background to keep an icon there. Drop them on a window to open them without an icon.</li>
      <li>Click an icon to select it; double-click or press <kbd>Enter</kbd> to open it. Shift- or ⌘-click selects more.</li>
      <li><kbd>Delete</kbd> removes the icon from the desktop (Undo puts it back). The file stays in Files.</li>
      <li><kbd>F2</kbd> renames the file. Right-click the background to clean up or sort icons.</li>
    </ul>
  {:else if helpSection === "files"}
    <h3>Files</h3>
    <ul>
      <li>Search, sort and filter the list. Tags say where a file came from: Imported, Created, Batch output or Example.</li>
      <li>Select several files with ⌘- or Shift-click to download, combine, compress, batch or delete them together.</li>
      <li><b>Download</b> saves the current version; <b>{ACTIONS.downloadOriginal}</b> saves the file as it came in.</li>
      <li><b>{ACTIONS.deleteFromEditFiles}</b> removes a file from this browser. It can't be undone.</li>
    </ul>
  {:else if helpSection === "storage"}
    <h3>Where files are kept</h3>
    <p>Your files are stored in this browser on this device. Nothing is uploaded. Clearing site data or a browser storage cleanup can remove them, so download anything important or keep a backup.</p>
    <p>In Chrome, a file you open from disk stays linked to it and is not copied into storage; Chrome asks for permission again after a reload. In Safari and Firefox, a file over 1 GB opens for this session only.</p>
    <p class="desk-note">{storageText}</p>
    <div class="desk-backup-actions">
      <button type="button" class="btn-outline" onclick={keepStorage}>Ask this browser to keep my files</button>
      <button type="button" class="btn-outline" disabled={backupBusy} onclick={exportBackup}>{ACTIONS.backUp}</button>
      <button type="button" class="btn-outline" disabled={backupBusy} onclick={chooseBackup}>{ACTIONS.restore}</button>
    </div>
    <p class="desk-note">A backup keeps your files, edits, windows and desktop icons in one file you can restore in another browser. The Mac app keeps files in a real folder instead.</p>
  {:else if helpSection === "sizes"}
    <h3>File sizes</h3>
    <p>{sizesHelp("web")}</p>
  {:else if helpSection === "windows"}
    <h3>Working in a window</h3>
    <ul>
      <li><b>File</b> holds {ACTIONS.save}, {ACTIONS.download}, {ACTIONS.export}, {ACTIONS.print}, {ACTIONS.rename} and {ACTIONS.revert}. <b>Tools</b> lists what this kind of file can do.</li>
      <li><b>Save</b> <kbd>⌘S</kbd> keeps your edits in this browser. A file with unsaved or kept edits shows “Edited”.</li>
      <li><b>{PLACES.transform}</b> (spreadsheets and text) cleans up and converts the whole file: trim spaces, remove duplicates, sort, split columns, change case, validate or pretty-print JSON, and more. Items with settings show a preview first. <b>Convert to…</b> adds a new file to Files and leaves this one as it was.</li>
      <li><kbd>⌘F</kbd> finds text in a PDF, spreadsheet or text file. <kbd>⌘Z</kbd> undoes the last edit; the Undo button in the window names it, such as “Undo Crop”.</li>
      <li>Archives: double-click a file inside to open it, or select files and choose <b>{ACTIONS.extract}</b> to add them to Files.</li>
      <li><kbd>Alt W</kbd> closes the focused window and <kbd>Alt M</kbd> minimizes it.</li>
    </ul>
  {:else if helpSection === "batch"}
    <h3>Batch</h3>
    <p>Batch converts, resizes or compresses many images, or many video and audio files, at once. It also converts many text and spreadsheet files: to UTF-8, to other line endings, CSV to TSV, JSON or XLSX, with spaces trimmed or empty lines removed. Select files in Files and choose <b>{ACTIONS.batch}</b>, or use <b>Add from Files…</b> in the Batch window. New files are added to Files tagged “Batch output” with a suffix such as “photo-resized.jpg”, unless you choose a folder. The originals are unchanged.</p>
  {:else}
    <h3>Keyboard</h3>
    <p><kbd>⌘K</kbd> search · <kbd>⌘O</kbd> open · <kbd>⌘S</kbd> save · <kbd>⌘F</kbd> find · <kbd>⌘Z</kbd> undo · <kbd>⌘P</kbd> print PDF · <kbd>Alt N</kbd> new · <kbd>Alt W</kbd> close window · <kbd>Alt M</kbd> minimize · <kbd>?</kbd> help · <kbd>Shift F10</kbd> menu for the focused control</p>
    <p class="desk-note">On a touch screen, press and hold for the same menus. PDF, image, spreadsheet, text, document, archive, font, video and audio files open here.</p>
  {/if}

  <svelte:fragment slot="actions">
    <button type="button" class="btn-outline" onclick={() => { const { w, h } = metrics(); closeHelp(); openPage("download", w, h); }}>Get the Mac App</button>
    <button type="button" class="btn-primary" onclick={closeHelp}>Done</button>
  </svelte:fragment>
</DeskDialog>

<DeskDialog open={$settingsOpen} title={PLACES.settings} onClose={() => settingsOpen.set(false)}>
  <h2>How the desk looks, and your backups.</h2>
  <fieldset class="settings-section">
    <legend class="settings-section-title">{APPEARANCE.label}</legend>
    <div class="settings-choices">
      {#each ["system", "light", "dark"] as const as value}
        <label><input type="radio" name="desk-appearance" checked={$prefs.appearance === value} onchange={() => setAppearance(value)} /> {APPEARANCE[value]}</label>
      {/each}
    </div>
  </fieldset>
  <section class="settings-section">
    <h3 class="settings-section-title">{PLACES.desktop}</h3>
    <div class="settings-row">
      <button type="button" class="btn-outline" onclick={() => { settingsOpen.set(false); openWallpaperPicker(); }}>Wallpaper…</button>
    </div>
  </section>
  <section class="settings-section">
    <h3 class="settings-section-title">Text files</h3>
    <label class="settings-check">
      <input
        type="checkbox"
        checked={textReadOnly}
        onchange={(event) => setTextReadOnly((event.currentTarget as HTMLInputElement).checked)}
      />
      Open text files read-only
    </label>
    <p class="settings-section-note">Prevents accidental edits when opening JSON, XML, Markdown or plain text to inspect and copy. Unlock any window with ⌘E.</p>
  </section>
  <section class="settings-section">
    <h3 class="settings-section-title">Backups</h3>
    <div class="settings-row">
      <button type="button" class="btn-outline" disabled={backupBusy} onclick={exportBackup}>{ACTIONS.backUp}</button>
      <button type="button" class="btn-outline" disabled={backupBusy} onclick={() => { settingsOpen.set(false); void chooseBackup(); }}>{ACTIONS.restore}</button>
    </div>
    <p class="settings-section-note">A backup keeps your files, edits, windows and desktop icons in one file you can restore in another browser.</p>
  </section>
  <section class="settings-section settings-danger">
    <div class="settings-row">
      <button type="button" class="btn2 danger" onclick={confirmClearDesktop}>Clear Desktop…</button>
    </div>
    <p class="settings-section-note">Clear desktop closes every window and removes every icon. Your files stay in Files.</p>
  </section>

  <svelte:fragment slot="actions">
    <button type="button" class="btn-primary" onclick={() => settingsOpen.set(false)}>Done</button>
  </svelte:fragment>
</DeskDialog>

<DeskDialog open={$deskConfirm !== null} title={$deskConfirm?.title ?? ""} onClose={() => deskConfirm.set(null)}>
  <h2>{$deskConfirm?.title ?? ""}</h2>
  <p class="desk-lede">{$deskConfirm?.message ?? ""}</p>
  <svelte:fragment slot="actions">
    <button type="button" class="btn-outline" onclick={() => deskConfirm.set(null)}>Cancel</button>
    <button
      type="button"
      class="btn-primary"
      class:desk-danger={$deskConfirm?.danger}
      onclick={() => { const question = $deskConfirm; deskConfirm.set(null); question?.run(); }}
    >{$deskConfirm?.confirm ?? "OK"}</button>
  </svelte:fragment>
</DeskDialog>

{#if $deskPrompt}
  {#key $deskPrompt}
    <PromptDialog
      title={$deskPrompt.title}
      label={$deskPrompt.label}
      value={$deskPrompt.value}
      confirmLabel={$deskPrompt.confirm}
      selectStem={$deskPrompt.selectStem ?? false}
      onConfirm={(value) => { const prompt = $deskPrompt; deskPrompt.set(null); prompt?.run(value); }}
      onClose={() => deskPrompt.set(null)}
    />
  {/key}
{/if}

<DeskDialog open={pendingBackup !== null} title="Restore workspace" onClose={cancelImport}>
  <h2>Replace this workspace?</h2>
  <p class="desk-lede">This restores {pendingBackup?.docs.length ?? 0} file{(pendingBackup?.docs.length ?? 0) === 1 ? "" : "s"} and {pendingBackup?.workspace.windows.length ?? 0} open window{(pendingBackup?.workspace.windows.length ?? 0) === 1 ? "" : "s"} from the backup. Files already in this browser will be replaced.</p>
  <p class="desk-note">The backup is kept where you chose it. Nothing is uploaded.</p>

  <svelte:fragment slot="actions">
    <button type="button" class="btn-outline" onclick={cancelImport}>Cancel</button>
    <button type="button" class="btn-primary" disabled={backupBusy} onclick={restoreBackup}>{backupBusy ? "Restoring…" : "Replace workspace"}</button>
  </svelte:fragment>
</DeskDialog>

<DeskDialog open={$wallpaperOpen} title="Wallpaper" extraClass="desk-wallpaper-dialog" onClose={closeWallpaperPicker}>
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

{#if $importJob.active}
  <div class="desk-job">
    <JobStatus
      active={$importJob.active}
      label={$importJob.label}
      done={$importJob.done}
      total={$importJob.total}
      onCancel={cancelImportJob}
    />
  </div>
{:else if backupJob.active}
  <div class="desk-job">
    <JobStatus
      active={backupJob.active}
      label={backupJob.label}
      done={backupJob.done}
      total={backupJob.total}
      onCancel={cancelBackupJob}
    />
  </div>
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
  .desk-job {
    position: fixed;
    left: 50%;
    bottom: 124px;
    z-index: 400;
    max-width: min(520px, calc(100vw - 32px));
    transform: translateX(-50%);
  }
  .desk-backup-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
  .desk-backup-actions .btn-outline { font-size: var(--text-xs); }
  .desk-help-topics { margin: 4px 0 12px; }
</style>
