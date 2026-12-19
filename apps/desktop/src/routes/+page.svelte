<script lang="ts">
  import { onMount, tick } from "svelte";
  import ShellBar from "../lib/ShellBar.svelte";
  import { formatBytes } from "../lib/format";
  import FileWorkspace from "../lib/FileWorkspace.svelte";
  import GeneratorWorkspace from "../lib/workspaces/generator/GeneratorWorkspace.svelte";
  import NewChooser from "../lib/NewChooser.svelte";
  import type { NewChoice } from "../lib/newChoices";
  import { createTauriGeneratorHost } from "../lib/platform/tauri/generatorHost";
  import BatchWorkspace from "../lib/workspaces/batch/BatchWorkspace.svelte";
  import { createTauriBatchHost } from "../lib/platform/tauri/batchHost";
  import FormatsDialog from "../lib/FormatsDialog.svelte";
  import HelpDialog from "../lib/HelpDialog.svelte";
  import { RELEASE } from "../lib/release";
  import MediaWorkspace from "../lib/workspaces/media/MediaWorkspace.svelte";
  import { createTauriMediaHost } from "../lib/platform/tauri/mediaHost";
  import { addCloseGuard, confirmDiscard, setSaveHandler, setUnsaved, unsavedState } from "../lib/platform/tauri/closeGuard";
  import { besideSource, describeWrite, folderOf, openWithDefaultApp, revealPath, writtenFileActions } from "../lib/platform/tauri/paths";
  import { ACTIONS, APPEARANCE, PLACES, revealLabel, workspaceName } from "../lib/vocabulary";
  import { detectClipboardTextFormat } from "../lib/workspaces/text/textFormat";
  import { DANGER_TOOLS, TOOL_ICONS, TOOL_IDS, TOOL_LABELS, capabilitiesFor, toolMenu, type ToastAction } from "../lib/workspaces/capabilities";
  import { transformMenu, transformsFor } from "../lib/workspaces/transforms";
  import PromptDialog from "../lib/PromptDialog.svelte";
  import CombinePdfs from "../lib/CombinePdfs.svelte";
  import SettingsWindow from "../lib/SettingsWindow.svelte";
  import type { MediaHost } from "../lib/workspaces/media/contracts";
  import PdfWorkspace from "../lib/workspaces/pdf/PdfWorkspace.svelte";
  import type { PdfHost } from "../lib/workspaces/contracts";
  import { createTauriPdfHost } from "../lib/platform/tauri/pdfHost";
  import { createDiskWatcher, type FileSignature } from "../lib/diskWatch";
  import ContextMenu from "../lib/ContextMenu.svelte";
  import { openMenu, type MenuItem } from "../lib/menu";
  import { editMenuItems } from "../lib/desk/editMenu";
  import type { MediaStatus } from "../lib/media/media";
  import {
    batchKindForPath,
    type BatchKind,
    type BatchScan,
  } from "../lib/batch/batch";

  type Section = "file" | "home" | "pdf" | "media" | "view" | "help" | "batch";
  type FileKind =
    | "pdf"
    | "image"
    | "table"
    | "text"
    | "media"
    | "archive"
    | "font"
    | "document"
    | "other";
  type Doc = {
    id: string;
    name: string;
    kind: FileKind;
    ext: string;
    size: string;
    pages: number;
    modified: string;
    path?: string;
    detail?: string;
    entries?: string[];
    /** A new document not saved anywhere yet; its first Save asks where. */
    untitled?: boolean;
  };
  type BootDoc = {
        kind: "file";
        path: string;
        name: string;
        size: number;
        fileKind: FileKind;
        extension: string;
        pages: number;
        entries: string[];
        detail: string;
        untitled?: boolean;
      };
  type RecentDoc = {
    path: string;
    name: string;
    size: number;
    pages: number;
    opened_at: number;
  };
  type PdfDocumentProxy = import("pdfjs-dist").PDFDocumentProxy;
  type PaletteAction = {
    id: string;
    label: string;
    detail?: string;
    shortcut?: string;
    run: () => void | Promise<void>;
  };

  const SUPPORTED_EXTENSIONS = [
    "pdf", "docx", "doc", "odt", "rtf", "txt", "md", "markdown", "epub",
    "xlsx", "xls", "ods", "csv", "tsv", "pptx", "ppt", "odp",
    "jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif", "tiff", "tif", "bmp", "svg",
    "ico", "psd",
    "mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma",
    "mp4", "mov", "webm", "avi", "mkv", "m4v", "wmv", "flv", "mpeg", "mpg",
    "json", "jsonc", "geojson", "ndjson", "jsonl",
    "xml", "yaml", "yml", "toml", "ini", "cfg", "conf", "env", "properties", "plist",
    "html", "htm", "css", "scss", "less",
    "js", "mjs", "cjs", "jsx", "ts", "tsx", "vue", "svelte",
    "sql", "py", "rb", "go", "rs", "java", "kt", "c", "h", "cc", "cpp", "hpp", "cs", "swift",
    "php", "lua", "pl", "r", "dart", "scala",
    "sh", "bash", "zsh", "fish", "ps1", "bat",
    "graphql", "proto", "log", "diff", "patch", "gitignore", "editorconfig", "npmrc", "srt", "vtt", "lock",
    "zip", "rar", "7z", "tar", "gz", "tgz", "ttf", "otf", "woff", "woff2",
  ];

  function extensionOf(name: string): string {
    const dot = name.lastIndexOf(".");
    return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  }

  function kindForExtension(extension: string): FileKind {
    const ext = extension.toLowerCase();
    if (ext === "pdf") return "pdf";
    if (["jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif", "tiff", "tif", "bmp", "svg", "ico", "psd"].includes(ext)) return "image";
    if (["csv", "tsv", "xlsx", "xls", "ods"].includes(ext)) return "table";
    if (["docx", "doc", "odt", "rtf", "epub", "pptx", "ppt", "odp"].includes(ext)) return "document";
    if (["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma", "mp4", "mov", "webm", "avi", "mkv", "m4v", "wmv", "flv", "mpeg", "mpg"].includes(ext)) return "media";
    if (["zip", "rar", "7z", "tar", "gz", "tgz"].includes(ext)) return "archive";
    if (["ttf", "otf", "woff", "woff2"].includes(ext)) return "font";
    if (SUPPORTED_EXTENSIONS.includes(ext)) return "text";
    return "other";
  }

  function kindLabel(kind: FileKind): string {
    return workspaceName(kind);
  }

  function iconForKind(kind: FileKind, extension = ""): string {
    if (kind === "pdf") return "#i-file-pdf";
    if (kind === "image") return extension === "svg" ? "#i-file-svg" : "#i-file-image";
    if (kind === "table") return extension === "csv" || extension === "tsv" ? "#i-file-csv" : "#i-file-xls";
    if (kind === "media") return ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma"].includes(extension) ? "#i-file-audio" : "#i-file-video";
    if (kind === "archive") return "#i-file-zip";
    if (kind === "font") return "#i-file-font";
    if (kind === "document") return extension === "xlsx" || extension === "xls" || extension === "ods" ? "#i-file-xls" : extension === "pptx" || extension === "ppt" || extension === "odp" ? "#i-file-ppt" : "#i-file-doc";
    if (kind === "text") return ["html", "htm", "css", "js", "ts", "json", "xml", "sql", "py", "rs"].includes(extension) ? "#i-file-code" : "#i-file-text";
    return "#i-file";
  }

  function isSupportedPath(path: string): boolean {
    return SUPPORTED_EXTENSIONS.includes(extensionOf(path));
  }

  function docFromFile(info: {
    path: string;
    name: string;
    size: number;
    fileKind: FileKind;
    extension: string;
    pages: number;
    entries: string[];
    detail: string;
    untitled?: boolean;
  }): Doc {
    return {
      untitled: info.untitled === true,
      id: info.path,
      name: info.name,
      kind: info.fileKind,
      ext: info.extension,
      size: formatBytes(info.size),
      pages: info.pages,
      modified: "Opened just now",
      path: info.path,
      entries: info.entries,
      detail: info.detail,
    };
  }

  function bootDoc(): Doc | null {
    if (typeof window === "undefined") return null;
    const injected = (window as { __EF_DOC?: unknown }).__EF_DOC;
    if (injected && typeof injected === "object" && (injected as BootDoc).kind === "file") {
      return docFromFile(injected as BootDoc);
    }
    return null;
  }

  const initialDoc = bootDoc();

  const settingsMode =
    typeof window !== "undefined" &&
    (window as { __EF_SETTINGS?: unknown }).__EF_SETTINGS === true;

  const generatorMode =
    typeof window !== "undefined" &&
    (window as { __EF_GENERATOR?: unknown }).__EF_GENERATOR === true;

  let batchMode = false;
  let batchKind: BatchKind | null = null;
  let batchSeedPaths: string[] = [];
  let batchBusy = false;
  const batchHost = createTauriBatchHost((message) => showToast(message));
  const generatorHost = createTauriGeneratorHost((message) => showToast(message));
  let batchWorkspace:
    | { addPaths: (paths: string[]) => Promise<void> }
    | undefined;

  let mode: "start" | "pdf" | "media" = initialDoc
    ? initialDoc.kind === "media"
      ? "media"
      : "pdf"
    : "start";
  let doc: Doc | null = initialDoc;
  let filePanelOpen = false;
  let fileTab: "open" | "recent" | "info" = "open";
  let formatsOpen = false;
  let helpOpen = false;
  let helpSection: "guide" | "shortcuts" | "limits" = "guide";
  let recents: RecentDoc[] = [];
  let theme: "light" | "dark" = "light";
  let toastMsg = "";
  let toastActions: ToastAction[] = [];
  let toastShow = false;
  let toastTimer: number | undefined;
  let page = 1;
  let zoom = 1;
  let paletteOpen = false;
  let paletteQuery = "";
  let paletteIndex = 0;
  let searchInput: HTMLInputElement | undefined;
  let mediaWorkspace:
    | {
        undo: () => void;
        redo: () => void;
        exportCopy: () => void;
        saveCopyFile: () => void;
        revert: () => void;
        focusTrim: () => void;
      }
    | undefined;
  let fileWorkspace:
    | {
        save: () => Promise<boolean>;
        saveCopy: () => Promise<void>;
        exportFile: () => Promise<void>;
        revert: () => Promise<void>;
        undo: () => void;
        redo: () => void;
        find: (replace?: boolean) => void;
        goToLine: () => void;
        copyAll: () => void;
        toggleInspector: () => void;
        isInspectorOpen: () => boolean;
        reloadFromDisk: () => Promise<boolean>;
        runTool: (id: string) => void;
        runTransform: (id: string) => void;
        zoom: (mode: string) => void;
      }
    | undefined;
  let pdfWorkspace:
    | {
        find: () => Promise<void>;
        zoomIn: () => void;
        zoomOut: () => void;
        fit: () => void;
        actualSize: () => void;
        print: () => Promise<void>;
        saveCopy: () => Promise<void>;
        nextPage: () => void;
        prevPage: () => void;
        findStep: (delta: 1 | -1) => Promise<void>;
        goToPage: (page: number) => void;
        save: () => Promise<boolean>;
        revert: () => Promise<void>;
        undo: () => void;
        redo: () => void;
        pageInfo: () => { page: number; pages: number };
        exportMenu: (x: number, y: number) => void;
        runTool: (id: string) => void;
      }
    | undefined;
  let generatorRef:
    | {
        savePrimary: () => Promise<boolean>;
      }
    | undefined;
  let mediaStatus: MediaStatus = {
    size: "",
    duration: "",
    selection: "",
    zoom: 100,
    saved: "Original untouched",
    mode: "Original preview",
  };
  let mediaCanUndo = false;
  let mediaCanRedo = false;

  function handleMediaStatus(next: MediaStatus) {
    mediaStatus = next;
  }

  let mediaUndoName: string | null = null;
  let mediaRedoName: string | null = null;
  function handleMediaHistory(next: { canUndo: boolean; canRedo: boolean; undo?: string | null; redo?: string | null }) {
    mediaCanUndo = next.canUndo;
    mediaCanRedo = next.canRedo;
    mediaUndoName = next.canUndo ? next.undo ?? "" : null;
    mediaRedoName = next.canRedo ? next.redo ?? "" : null;
  }

  function handleMediaUndo() {
    mediaWorkspace?.undo();
  }

  function handleMediaRedo() {
    mediaWorkspace?.redo();
  }

  $: isMac = (typeof document !== "undefined" ? document.documentElement.dataset.os : "macos") === "macos";
  $: isPrintable =
    generatorMode ||
    (!!doc &&
      (doc.kind === "pdf" ||
        doc.kind === "image" ||
        doc.kind === "table" ||
        doc.kind === "text" ||
        doc.kind === "document"));
  $: hasFile = !!doc?.path && !doc.untitled;
  $: paletteActions = [
    {
      id: "open",
      label: ACTIONS.open,
      detail: "Choose files from this computer",
      shortcut: isMac ? "⌘O" : "Ctrl+O",
      run: () => openFileDialog(),
    },
    {
      id: "new",
      label: ACTIONS.new,
      detail: "Text, spreadsheet, PDF document or a template",
      shortcut: isMac ? "⌘N" : "Ctrl+N",
      run: openNew,
    },
    {
      id: "new-from-clipboard",
      label: ACTIONS.newFromClipboard,
      detail: "Inspect clipboard JSON, XML, Markdown, text or image",
      shortcut: isMac ? "⇧⌘V" : "Ctrl+Shift+V",
      run: () => void newFromClipboard(),
    },
    ...(doc || generatorMode
      ? [
          { id: "save", label: ACTIONS.save, shortcut: isMac ? "⌘S" : "Ctrl+S", run: saveNow },
          { id: "save-copy", label: ACTIONS.saveCopy, shortcut: isMac ? "⇧⌘S" : "Ctrl+Shift+S", run: saveCopyNow },
          { id: "export", label: ACTIONS.export, shortcut: isMac ? "⇧⌘E" : "Ctrl+Shift+E", run: exportNow },
        ]
      : []),
    ...(doc ? [{ id: "revert", label: ACTIONS.revert, run: revertNow }] : []),
    ...(hasFile
      ? [
          { id: "rename", label: ACTIONS.rename, run: renameFile },
          { id: "reveal", label: revealLabel(document.documentElement.dataset.os ?? "macos"), run: revealFile },
          ...(doc?.kind === "document" ? [{ id: "open-default", label: ACTIONS.openInDefaultApp, run: openDefault }] : []),
        ]
      : []),
    ...(isPrintable
      ? [{ id: "print", label: ACTIONS.print, shortcut: isMac ? "⌘P" : "Ctrl+P", run: printCurrent }]
      : []),
    ...(doc && doc.kind !== "pdf" && doc.kind !== "media" && doc.kind !== "image"
      ? [{ id: "toggle-file-info", label: "Toggle File Info", shortcut: isMac ? "⌘I" : "Ctrl+I", run: () => fileWorkspace?.toggleInspector() }]
      : []),
    ...(doc?.kind === "text"
      ? [
          { id: "copy-all", label: ACTIONS.copyAllText, shortcut: isMac ? "⇧⌘C" : "Ctrl+Shift+C", run: () => fileWorkspace?.copyAll() },
          { id: "find", label: ACTIONS.find, shortcut: isMac ? "⌘F" : "Ctrl+F", run: () => fileWorkspace?.find(false) },
          { id: "find-replace", label: ACTIONS.findReplace, shortcut: isMac ? "⌥⌘F" : "Ctrl+Alt+F", run: () => fileWorkspace?.find(true) },
          { id: "go-to-line", label: ACTIONS.goToLine, shortcut: isMac ? "⌥⌘G" : "Ctrl+Alt+G", run: () => fileWorkspace?.goToLine() },
          { id: "zoom-actual", label: "Actual Size", shortcut: isMac ? "⌘0" : "Ctrl+0", run: () => fileWorkspace?.zoom("actual") },
          { id: "zoom-in", label: "Zoom In", shortcut: isMac ? "⌘+" : "Ctrl++", run: () => fileWorkspace?.zoom("in") },
          { id: "zoom-out", label: "Zoom Out", shortcut: isMac ? "⌘−" : "Ctrl+-", run: () => fileWorkspace?.zoom("out") },
        ]
      : doc?.kind === "document"
        ? [
            { id: "copy-all", label: ACTIONS.copyAllText, run: () => fileWorkspace?.copyAll() },
            { id: "zoom-actual", label: "Actual Size", shortcut: isMac ? "⌘0" : "Ctrl+0", run: () => fileWorkspace?.zoom("actual") },
            { id: "zoom-in", label: "Zoom In", shortcut: isMac ? "⌘+" : "Ctrl++", run: () => fileWorkspace?.zoom("in") },
            { id: "zoom-out", label: "Zoom Out", shortcut: isMac ? "⌘−" : "Ctrl+-", run: () => fileWorkspace?.zoom("out") },
          ]
        : doc?.kind === "image"
          ? [{ id: "copy-image", label: ACTIONS.copyImage, shortcut: isMac ? "⌘C" : "Ctrl+C", run: () => fileWorkspace?.copyAll() }]
          : doc?.kind === "table"
            ? [{ id: "copy-table", label: ACTIONS.copyTable, run: () => fileWorkspace?.copyAll() }]
            : []),
    ...(doc?.kind === "pdf"
      ? [
          { id: "find", label: ACTIONS.find, shortcut: isMac ? "⌘F" : "Ctrl+F", run: () => void pdfWorkspace?.find() },
          { id: "go-to-page", label: "Go to Page…", run: askGoToPage },
          { id: "zoom-actual", label: "Actual Size", run: () => pdfWorkspace?.actualSize() },
          { id: "zoom-in", label: "Zoom In", run: () => pdfWorkspace?.zoomIn() },
          { id: "zoom-out", label: "Zoom Out", run: () => pdfWorkspace?.zoomOut() },
          { id: "zoom-fit", label: "Zoom to Fit", run: () => pdfWorkspace?.fit() },
        ]
      : []),
    ...transformsFor(doc?.kind, doc?.ext ?? "").map((def) => ({
      id: `transform:${def.id}`,
      label: def.label.replace(/…$/, ""),
      detail: `Transform · ${def.submenu ?? def.group}`,
      run: () => fileWorkspace?.runTransform(def.id),
    })),
    ...(doc || generatorMode
      ? [{ id: "close", label: ACTIONS.closeWindow, shortcut: isMac ? "⌘W" : "Ctrl+W", run: closeFile }]
      : []),
    { id: "combine", label: ACTIONS.combinePdfs, detail: "Pick PDFs and put them in order", run: () => openCombine() },
    { id: "batch", label: ACTIONS.batch, detail: "Resize, convert or clean up many images, videos, audio, text or spreadsheet files", run: startBatch },
    { id: "compress-files", label: ACTIONS.compressFiles, detail: "Put files into one ZIP archive", run: compressFiles },
    { id: "home", label: PLACES.home, shortcut: isMac ? "⇧⌘H" : undefined, run: goHome },
    { id: "settings", label: `${PLACES.settings}…`, detail: APPEARANCE.label, shortcut: isMac ? "⌘," : undefined, run: openSettings },
    { id: "formats", label: "Supported file types", run: openFormats },
    { id: "help", label: "EditFiles Help", run: openHelp },
    { id: "shortcuts", label: "Keyboard shortcuts", run: openShortcuts },
    ...recents.map((recent) => ({
      id: `recent:${recent.path}`,
      label: recent.name,
      detail: `${PLACES.recentFiles} · ${displayFolder(recent.path)}`,
      run: () => openPath(recent.path),
    })),
  ] as PaletteAction[];
  $: filteredActions = paletteActions.filter((action) => {
    const query = paletteQuery.trim().toLowerCase();
    return (
      !query ||
      `${action.label} ${action.detail ?? ""}`.toLowerCase().includes(query)
    );
  });
  $: if (paletteIndex >= filteredActions.length) {
    paletteIndex = Math.max(0, filteredActions.length - 1);
  }

  $: activeSection = (helpOpen
    ? "help"
    : batchMode
      ? "batch"
      : filePanelOpen
        ? "file"
        : mode === "pdf"
          ? "pdf"
          : mode === "media"
            ? "media"
            : "home") as Section;
  $: pageCount = doc?.pages ?? 3;
  let mediaHost: MediaHost | null = null;
  let mediaHostPath = "";
  $: if (doc && doc.kind === "media" && doc.path) {
    if (mediaHostPath !== doc.path || !mediaHost) {
      if (mediaHost) void mediaHost.dispose();
      mediaHost = createTauriMediaHost({
        path: doc.path,
        name: doc.name,
        ext: doc.ext,
        notify: showToast,
      });
      mediaHostPath = doc.path;
    }
  } else if (mediaHost) {
    void mediaHost.dispose();
    mediaHost = null;
    mediaHostPath = "";
  }
  let pdfHost: PdfHost | null = null;
  let pdfHostKey = "";
  $: if (doc && doc.kind === "pdf" && doc.path) {
    const nextKey = `${doc.path}:${reloadNonce}`;
    if (pdfHostKey !== nextKey || !pdfHost) {
      pdfHost = createTauriPdfHost({
        path: doc.path,
        name: doc.name,
        notify: showToast,
        initialPage: Math.max(1, page),
        initialZoom: zoom > 0 ? zoom : 1,
        onView: (nextPage, nextZoom) => {
          page = nextPage;
          zoom = nextZoom;
        },
        onPages: (pages) => {
          if (doc && doc.pages !== pages) doc = { ...doc, pages };
        },
        onHistory: (state) => {
          pdfHistory = state;
          setUnsaved("pdf", state.edited);
        },
        onStatus: (text) => {
          pdfStatus = text;
        },
      });
      pdfHostKey = nextKey;
    }
  } else if (pdfHost) {
    pdfHost = null;
    pdfHostKey = "";
  }
  /** The PDF workspace's busy line ("Rotating pages…"), shown in the footer. */
  let pdfStatus = "";
  let pdfHistory: { edited: boolean; undo: string | null; redo: string | null } = { edited: false, undo: null, redo: null };
  onMount(() => {
    if (import.meta.env.DEV) {
      (
        window as {
          __EF_OPEN_BATCH?: (kind: BatchKind, paths: string[]) => void;
        }
      ).__EF_OPEN_BATCH = (kind, paths) => openBatch(kind, paths);
    }

    const stored = localStorage.getItem("ef-theme");
    theme =
      stored === "light" || stored === "dark"
        ? stored
        : window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
    applyTheme();
    updateTitle();
    loadRecents();

    const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemTheme = () => {
      if (localStorage.getItem("ef-theme")) return;
      theme = systemTheme.matches ? "dark" : "light";
      applyTheme();
    };
    systemTheme.addEventListener("change", onSystemTheme);

    // Settings (another window) changes the appearance; null means Match system.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "ef-theme") return;
      theme =
        event.newValue === "light" || event.newValue === "dark"
          ? event.newValue
          : systemTheme.matches
            ? "dark"
            : "light";
      applyTheme();
    };
    window.addEventListener("storage", onStorage);

    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    // Ask before Cmd-W, the close button, Close file or Quit discard unsaved edits.
    unlisteners.push(
      addCloseGuard(() =>
        confirmDiscard(generatorMode ? `this ${templatesTitle.replace(/^New /, "")}` : doc?.name ? `“${doc.name}”` : "this file"),
      ),
    );
    setSaveHandler(async () => {
      if (generatorMode) return generatorRef ? generatorRef.savePrimary() : false;
      if (doc?.kind === "pdf") return pdfWorkspace ? pdfWorkspace.save() : false;
      return doc && fileWorkspace ? fileWorkspace.save() : false;
    });

    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const currentWindow = getCurrentWindow();
        const unlisten = await currentWindow.listen<string>("shell-menu", (event) =>
          handleMenu(event.payload),
        );
        const unlistenRecents = await listen("recents-updated", () => loadRecents());
        const unlistenDrop = await currentWindow.onDragDropEvent((event) => {
          if (event.payload.type !== "drop") return;
          void handleDrop(event.payload.paths);
        });
        const unlistenHome = await currentWindow.listen<[string, string[]]>("home-action", (event) =>
          runHomeAction(event.payload[0], event.payload[1]),
        );
        const unlistenFocus = await currentWindow.onFocusChanged(({ payload }) => {
          windowFocused = payload;
          if (payload) void checkDiskChange();
        });
        windowFocused = await currentWindow.isFocused();
        const fresh = [unlisten, unlistenRecents, unlistenDrop, unlistenHome, unlistenFocus];
        if (cancelled) {
          fresh.forEach((fn) => fn());
        } else {
          unlisteners.push(...fresh);
        }
        if (doc?.path && !doc.untitled) {
          startDiskWatch(doc.path);
        }
        if (currentWindow.label === "main") {
          const { invoke } = await import("@tauri-apps/api/core");
          const pending = await invoke<[string, string[]] | null>("take_home_action");
          if (pending && !cancelled) runHomeAction(pending[0], pending[1]);
          const home = await import("@tauri-apps/api/path").then((path) => path.homeDir()).catch(() => "");
          homeDir = home.replace(/\/$/, "");
        }
      } catch {
        // Browser preview.
      }
    })();

    return () => {
      cancelled = true;
      diskWatcher.stop();
      unlisteners.forEach((fn) => fn());
      systemTheme.removeEventListener("change", onSystemTheme);
      window.removeEventListener("storage", onStorage);
    };
  });

  function applyTheme() {
    document.documentElement.dataset.theme = theme;
  }


  let templatesTitle = "Templates";

  /** An untitled document was saved: the window now shows that file. */
  function adoptUntitled(info: { path: string; name: string; size: number }) {
    if (!doc) return;
    doc = { ...doc, id: info.path, path: info.path, name: info.name, size: formatBytes(info.size), untitled: false };
    startDiskWatch(info.path);
    void updateTitle();
  }

  // ---- Live reload when a file changes on disk ----
  let diskChanged = false;
  let diskMissing = false;
  let reloadNonce = 0;

  function hasUnsavedEdits(): boolean {
    return $unsavedState || (doc?.kind === "pdf" ? pdfHistory.edited : imageHistory.edited) || mediaUndoName !== null;
  }

  async function performDiskReload(): Promise<boolean> {
    if (!doc) return false;
    if (doc.kind === "text") {
      const reloaded = (await fileWorkspace?.reloadFromDisk()) ?? false;
      if (!reloaded) return false;
    } else {
      if (doc.kind === "pdf") {
        pdfHistory = { edited: false, undo: null, redo: null };
        setUnsaved("pdf", false);
      } else if (doc.kind === "image") {
        imageHistory = { undo: null, redo: null, edited: false };
        setUnsaved("image", false);
      } else if (doc.kind === "table") {
        setUnsaved("table", false);
      } else if (doc.kind === "media") {
        mediaUndoName = null;
        mediaRedoName = null;
        setUnsaved("media", false);
      }
      reloadNonce += 1;
    }
    diskChanged = false;
    diskMissing = false;
    showToast("Reloaded from disk.");
    return true;
  }

  const diskWatcher = createDiskWatcher({
    readSignature: async (path) => {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<FileSignature>("file_signature", { path });
    },
    hasUnsavedEdits,
    isVisible: () => document.visibilityState === "visible",
    onSizeChange: (size) => {
      if (doc) doc = { ...doc, size: formatBytes(size) };
    },
    onConflict: () => {
      diskChanged = true;
    },
    onMissingChange: (missing) => {
      diskMissing = missing;
    },
    onReload: performDiskReload,
  });

  function startDiskWatch(path: string) {
    if (!("__TAURI_INTERNALS__" in window) || !path) return;
    diskChanged = false;
    diskMissing = false;
    diskWatcher.start(path);
  }

  async function checkDiskChange() {
    if (!("__TAURI_INTERNALS__" in window) || !doc?.path || doc.untitled) return;
    await diskWatcher.checkNow();
  }

  async function applyDiskReload(): Promise<boolean> {
    if (!doc) return false;
    return diskWatcher.applyManualReload();
  }

  async function updateTitle() {
    // A document window is titled by its file name alone, like every Mac document app.
    const title = settingsMode
      ? "Settings"
      : batchMode
      ? "Batch"
      : generatorMode
        ? templatesTitle
        : (mode === "pdf" || mode === "media") && doc
          ? doc.name
          : "EditFiles";
    document.title = title;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().setTitle(title);
    } catch {
      // Browser preview: document.title is enough.
    }
  }

  /** Show a status message; `actions` (such as Open or Show in Finder) say what comes next. */
  function showToast(message: string, actions: ToastAction[] = []) {
    toastMsg = message;
    toastActions = actions;
    toastShow = true;
    scheduleToastHide();
  }

  function scheduleToastHide() {
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toastShow = false), toastActions.length ? 8000 : 2600);
  }

  function runToastAction(action: ToastAction) {
    toastShow = false;
    action.run();
  }

  async function loadRecents() {
    if (!("__TAURI_INTERNALS__" in window)) return;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      recents = await invoke<RecentDoc[]>("list_recents");
    } catch (error) {
      console.warn("Could not load recent files", error);
    }
  }

  function formatRecentDate(openedAt: number): string {
    const date = new Date(openedAt);
    const now = new Date();
    if (date.toDateString() === now.toDateString()) {
      return `Today, ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    }
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  /** Open a Templates window, on `mode` when given. */
  async function openGenerator(mode?: string) {
    if (!("__TAURI_INTERNALS__" in window)) {
      showToast("Open the desktop app to use Templates.");
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_generator", { mode: mode ?? null });
    } catch {
      showToast("The Templates window could not open.");
    }
  }

  let newOpen = false;

  /** The New chooser (⌘N). */
  function openNew() {
    newOpen = true;
  }

  function createNew(choice: NewChoice) {
    newOpen = false;
    if (choice === "text" || choice === "spreadsheet") void newUntitled(choice);
    else void openGenerator(choice);
  }

  /** A blank text document or spreadsheet in a new untitled window. */
  async function newUntitled(kind: "text" | "spreadsheet") {
    if (!("__TAURI_INTERNALS__" in window)) {
      showToast("Open the desktop app to make a new document.");
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("new_untitled", { kind });
    } catch (error) {
      showToast(typeof error === "string" ? error : "The new document could not be created.");
    }
  }

  function bytesToBase64(bytes: Uint8Array): string {
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  /** Open clipboard text (JSON/XML/HTML/Markdown/plain text) or image in a new untitled window. */
  async function newFromClipboard() {
    if (!("__TAURI_INTERNALS__" in window)) {
      showToast("Open the desktop app to create a window from the clipboard.");
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      if (typeof navigator.clipboard?.read === "function") {
        try {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            const imageType = item.types.find((type) => type.startsWith("image/"));
            if (imageType) {
              const blob = await item.getType(imageType);
              const bytes = new Uint8Array(await blob.arrayBuffer());
              const ext = imageType === "image/jpeg" ? "jpg" : imageType.split("/")[1]?.split("+")[0] || "png";
              await invoke("new_from_clipboard", {
                name: `Clipboard.${ext}`,
                extension: ext,
                contentsBase64: bytesToBase64(bytes),
                fileKind: "image",
              });
              return;
            }
          }
        } catch {
          // Fall through to readText when clipboard.read is restricted.
        }
      }
      const text = await navigator.clipboard.readText();
      if (!text) {
        showToast("The clipboard is empty.");
        return;
      }
      const detected = detectClipboardTextFormat(text);
      await invoke("new_from_clipboard", {
        name: detected.name,
        extension: detected.ext,
        contentsBase64: bytesToBase64(new TextEncoder().encode(text)),
        fileKind: "text",
      });
    } catch (error) {
      showToast(typeof error === "string" ? error : "The clipboard could not be read.");
    }
  }

  function openBatch(kind: BatchKind | null, paths: string[] = []) {
    batchMode = true;
    batchKind = kind;
    batchSeedPaths = paths;
    batchBusy = false;
    filePanelOpen = false;
    formatsOpen = false;
    helpOpen = false;
    paletteOpen = false;
    mode = "start";
    doc = null;
    updateTitle();
  }

  function closeBatch() {
    if (batchBusy) {
      showToast("Cancel the batch before leaving it.");
      return;
    }
    goStart();
  }

  async function handleDrop(paths: string[]) {
    if (!paths.length) return;

    const supported = paths.filter(isSupportedPath);
    const mayBeFolders = paths.filter((path) => !isSupportedPath(path));
    let files = [...supported];
    let fromFolder = false;
    let skipped = 0;

    for (const path of mayBeFolders) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const scan = await invoke<BatchScan>("scan_batch_folder", {
          directory: path,
        });
        files.push(...scan.files.map((file) => file.path));
        fromFolder = true;
        skipped += scan.skipped;
      } catch {
        // Not a folder: let the backend sniff extensionless or unfamiliar plain-text files.
        try {
          const { invoke } = await import("@tauri-apps/api/core");
          const info = await invoke<{ kind: string }>("inspect_file_path", { path });
          if (info.kind !== "other") files.push(path);
        } catch {
          // Unreadable or unsupported; handled below.
        }
      }
    }

    files = [...new Set(files)];
    if (!files.length) {
      showToast("That format is not supported yet.");
      return;
    }
    if (skipped > 0) {
      showToast(
        `${skipped} unsupported file${skipped === 1 ? "" : "s"} skipped.`,
      );
    }
    if (batchMode) {
      await batchWorkspace?.addPaths(files);
      return;
    }
    if (files.length === 1 && !fromFolder) {
      await openPath(files[0]);
      return;
    }

    // Several files: decide by what was dropped (docs/REDESIGN.md 1.1). Dropping never
    // replaces the document in this window.
    const pdfs = files.filter((path) => extensionOf(path) === "pdf");
    const batchable = files.filter((path) => batchKindForPath(path) !== null);
    if (pdfs.length === files.length) {
      const choice = await askChoice(
        `Combine these ${files.length} PDFs into one PDF, or open each one?`,
        "Combine into one PDF",
        "Open each",
      );
      if (choice === "first") openCombine(files);
      else if (choice === "second") await openEach(files);
      return;
    }
    if (batchable.length === files.length) {
      const choice = await askChoice(
        `Batch these ${files.length} files, or open each one?`,
        "Batch",
        "Open each",
      );
      if (choice === "first") startBatch(files);
      else if (choice === "second") await openEach(files);
      return;
    }
    await openEach(files);
  }

  /** Open each file in its own window, asking first when there are more than 10. */
  async function openEach(paths: string[]) {
    if (paths.length > 10) {
      const choice = await askChoice(`Open ${paths.length} windows, one for each file?`, `Open ${paths.length} windows`, "Cancel");
      if (choice !== "first") return;
    }
    for (const path of paths) await openPath(path);
  }

  /** A two-button question with Cancel; resolves to the button chosen, or null. */
  async function askChoice(text: string, first: string, second: string): Promise<"first" | "second" | null> {
    try {
      const { message } = await import("@tauri-apps/plugin-dialog");
      const answer =
        second === "Cancel"
          ? await message(text, { title: "EditFiles", kind: "info", buttons: { ok: first, cancel: "Cancel" } })
          : await message(text, { title: "EditFiles", kind: "info", buttons: { yes: first, no: second, cancel: "Cancel" } });
      if (answer === first) return "first";
      if (answer === second && second !== "Cancel") return "second";
      return null;
    } catch {
      return window.confirm(`${text}\n\nOK: ${first}. Cancel: ${second}.`) ? "first" : second === "Cancel" ? null : "second";
    }
  }

  async function openPath(path: string) {
    if (!("__TAURI_INTERNALS__" in window)) {
      showToast("Open real files from the desktop app.");
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_document", { path });
    } catch (error) {
      showToast(typeof error === "string" ? error : "Could not open this PDF.");
    }
  }

  async function openFileDialog(prefer?: "pdf" | "images" | "media") {
    if (!("__TAURI_INTERNALS__" in window)) {
      showToast("Open real files from the desktop app.");
      return;
    }
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const allFilters = [
        { name: "Supported files", extensions: SUPPORTED_EXTENSIONS },
        { name: "PDF", extensions: ["pdf"] },
        { name: "Images", extensions: ["jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif", "tiff", "tif", "bmp", "svg", "ico"] },
        { name: "Tables", extensions: ["csv", "tsv", "xlsx", "xls", "ods"] },
        { name: "Text", extensions: ["txt", "md", "markdown", "json", "jsonc", "jsonl", "ndjson", "xml", "yaml", "yml", "toml", "ini", "env", "log", "html", "css", "js", "ts", "py", "rs", "sql", "sh"] },
        { name: "Media", extensions: ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma", "mp4", "mov", "webm", "avi", "mkv", "m4v", "wmv", "flv", "mpeg", "mpg"] },
        { name: "Archives", extensions: ["zip", "tar", "gz", "tgz", "7z", "rar"] },
        { name: "Fonts", extensions: ["ttf", "otf", "woff", "woff2"] },
        { name: "Documents", extensions: ["docx", "doc", "odt", "rtf", "epub", "pptx", "ppt", "odp"] },
        { name: "All files", extensions: ["*"] },
      ];
      const preferredName =
        prefer === "pdf" ? "PDF" : prefer === "images" ? "Images" : prefer === "media" ? "Media" : null;
      const filters = preferredName
        ? [
            ...allFilters.filter((entry) => entry.name === preferredName),
            ...allFilters.filter((entry) => entry.name !== preferredName),
          ]
        : allFilters;
      const selected = await open({
        multiple: true,
        directory: false,
        filters,
      });
      const paths = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (paths.length) await openEach(paths);
    } catch {
      showToast("The file dialog could not open.");
    }
  }

  async function openSearch() {
    paletteQuery = "";
    paletteIndex = 0;
    paletteOpen = true;
    await tick();
    searchInput?.focus();
  }

  function closeSearch() {
    paletteOpen = false;
  }

  function runPaletteAction(action: PaletteAction | undefined) {
    if (!action) return;
    paletteOpen = false;
    void action.run();
  }

  function paletteKeydown(event: KeyboardEvent) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      paletteIndex = Math.min(filteredActions.length - 1, paletteIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      paletteIndex = Math.max(0, paletteIndex - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      runPaletteAction(filteredActions[paletteIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeSearch();
    }
  }

  function openFormats() {
    helpOpen = false;
    formatsOpen = true;
  }

  function openHelp() {
    formatsOpen = false;
    helpSection = "guide";
    helpOpen = true;
  }

  function openShortcuts() {
    formatsOpen = false;
    helpSection = "shortcuts";
    helpOpen = true;
  }

  async function printCurrent() {
    if (!isPrintable) {
      showToast("Printing is available for PDF, image, spreadsheet, text, document and Templates windows.");
      return;
    }
    filePanelOpen = false;
    formatsOpen = false;
    helpOpen = false;
    paletteOpen = false;
    if (mode === "pdf" && doc?.kind === "pdf" && doc.path) {
      await pdfWorkspace?.print();
      return;
    }
    await tick();
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("print_window");
    } catch {
      try {
        window.print();
      } catch {
        showToast("The system print dialog could not open.");
      }
    }
  }

  function isEditableFocus(): boolean {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return false;
    return (
      active.tagName === "INPUT" ||
      active.tagName === "TEXTAREA" ||
      active.isContentEditable
    );
  }

  function handleMenu(id: string) {
    if (id.startsWith("tool:")) {
      runTool(id.slice(5));
      return;
    }
    if (id.startsWith("transform:")) {
      fileWorkspace?.runTransform(id.slice(10));
      return;
    }
    switch (id) {
      case "new":
        openNew();
        break;
      case "open":
        openFileDialog();
        break;
      case "save":
        saveNow();
        break;
      case "save-copy":
        saveCopyNow();
        break;
      case "export":
        exportNow();
        break;
      case "revert":
        revertNow();
        break;
      case "rename":
        renameFile();
        break;
      case "reveal":
        revealFile();
        break;
      case "combine":
        openCombine();
        break;
      case "batch":
        startBatch();
        break;
      case "compress-files":
        void compressFiles();
        break;
      case "print":
        void printCurrent();
        break;
      case "close-file":
        if (batchMode) closeBatch();
        else if (mode === "pdf" || mode === "media") closeFile();
        else closeWindow();
        break;
      case "search":
        openSearch();
        break;
      case "find":
        if (doc?.kind === "pdf") void pdfWorkspace?.find();
        else if (doc?.kind === "table" || doc?.kind === "text") fileWorkspace?.find();
        break;
      case "find-replace":
        if (doc?.kind === "text") fileWorkspace?.find(true);
        break;
      case "find-next":
        if (doc?.kind === "pdf") void pdfWorkspace?.findStep(1);
        break;
      case "find-previous":
        if (doc?.kind === "pdf") void pdfWorkspace?.findStep(-1);
        break;
      case "zoom-actual":
        if (doc?.kind === "pdf") pdfWorkspace?.actualSize();
        else if (doc?.kind === "image" || doc?.kind === "text" || doc?.kind === "document") fileWorkspace?.zoom("actual");
        break;
      case "zoom-in":
        if (doc?.kind === "pdf") pdfWorkspace?.zoomIn();
        else if (doc?.kind === "text" || doc?.kind === "document") fileWorkspace?.zoom("in");
        break;
      case "zoom-out":
        if (doc?.kind === "pdf") pdfWorkspace?.zoomOut();
        else if (doc?.kind === "text" || doc?.kind === "document") fileWorkspace?.zoom("out");
        break;
      case "zoom-fit":
        if (doc?.kind === "pdf") pdfWorkspace?.fit();
        else if (doc?.kind === "image") fileWorkspace?.zoom("fit");
        break;
      case "go-to-page":
        if (doc?.kind === "text") fileWorkspace?.goToLine();
        else askGoToPage();
        break;
      case "undo":
        if (doc?.kind === "table" && mode !== "media") fileWorkspace?.undo();
        else if (isEditableFocus()) document.execCommand("undo");
        else if (mode === "media") mediaWorkspace?.undo();
        else if (doc?.kind === "pdf") pdfWorkspace?.undo();
        else if (doc?.kind === "image") fileWorkspace?.undo();
        break;
      case "redo":
        if (doc?.kind === "table" && mode !== "media") fileWorkspace?.redo();
        else if (isEditableFocus()) document.execCommand("redo");
        else if (mode === "media") mediaWorkspace?.redo();
        else if (doc?.kind === "pdf") pdfWorkspace?.redo();
        else if (doc?.kind === "image") fileWorkspace?.redo();
        break;
      case "help":
        openHelp();
        break;
      case "shortcuts":
        openShortcuts();
        break;
      case "formats":
        openFormats();
        break;
    }
  }

  // ---- Home, recent files and tools (docs/REDESIGN.md 1.1) ----

  let homeDir = "";

  /** "~/Documents/Finance": a recent file's folder, with the home folder shortened. */
  function displayFolder(path: string): string {
    const folder = folderOf(path);
    if (homeDir && (folder === homeDir || folder.startsWith(`${homeDir}/`))) return `~${folder.slice(homeDir.length)}`;
    return folder;
  }

  async function clearRecents() {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("clear_recents");
    } catch {
      showToast("Recent files could not be cleared.");
    }
  }

  async function removeRecent(path: string) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("remove_recent", { path });
    } catch {
      showToast("That file could not be removed from Recent files.");
    }
  }

  async function copyPath(path: string) {
    try {
      await navigator.clipboard.writeText(path);
      showToast("Copied the path.");
    } catch {
      showToast("The clipboard is not available.");
    }
  }

  let combineOpen = false;
  let combineSeed: string[] = [];

  /** Combine PDFs…: the order list, seeded with `paths` (dropped PDFs) or a picker. */
  function openCombine(paths: string[] = []) {
    combineSeed = paths;
    combineOpen = true;
  }

  /** Batch… replaces a window's content, so document windows hand it to Home. */
  function startBatch(paths: string[] = []) {
    if (doc || generatorMode) {
      void invokeHome("batch", paths);
      return;
    }
    const kinds = new Set(paths.map((path) => batchKindForPath(path)));
    openBatch(kinds.size === 1 && kinds.has("image") ? "images" : kinds.size === 1 && kinds.has("media") ? "media" : null, paths);
  }

  async function invokeHome(id: string, paths: string[] = []) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("home_action", { id, paths });
    } catch {
      showToast("Home could not be opened.");
    }
  }

  function goHome() {
    if (!doc && !generatorMode) {
      if (batchMode) closeBatch();
      return;
    }
    void invokeHome("show");
  }

  /** Something Home was asked to do from another window (or when it was reopened). */
  function runHomeAction(id: string, paths: string[]) {
    if (id === "batch") startBatch(paths);
    else if (id === "show") return;
    else handleMenu(id);
  }

  async function openSettings() {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_settings");
    } catch {
      showToast("Settings could not be opened.");
    }
  }

  /** Compress Files…: pick files, write one ZIP beside the first, like Finder's Compress. */
  async function compressFiles() {
    try {
      const { open, save } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ multiple: true, directory: false });
      const sources = Array.isArray(picked) ? picked : picked ? [picked] : [];
      if (!sources.length) return;
      const destination = await save({
        defaultPath: besideSource(sources[0], sources.length === 1 ? `${basenameOf(sources[0])}.zip` : "Archive.zip"),
        filters: [{ name: "ZIP archive", extensions: ["zip"] }],
      });
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("create_zip", { sources, destination });
      showToast(
        `Saved ${describeWrite(destination)} with ${sources.length} ${sources.length === 1 ? "file" : "files"}.`,
        writtenFileActions(destination, { onError: (message) => showToast(message) }),
      );
    } catch (error) {
      showToast(typeof error === "string" ? error : "The archive could not be written.");
    }
  }

  function basenameOf(path: string): string {
    const name = path.split(/[\\/]/).pop() ?? path;
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(0, dot) : name;
  }

  // ---- The document's title menu: Rename…, Show in Finder, Copy path, Revert ----

  let prompt:
    | { title: string; label: string; value: string; confirm: string; type: "text" | "number"; stem: boolean; max?: number; run: (value: string) => void }
    | null = null;

  function renameFile() {
    if (!doc?.path || doc.untitled) return;
    if ($unsavedState) {
      showToast("Save your changes before renaming.");
      return;
    }
    const path = doc.path;
    prompt = {
      title: ACTIONS.rename.replace("…", ""),
      label: "Name",
      value: doc.name,
      confirm: "Rename",
      type: "text",
      stem: true,
      run: async (name) => {
        try {
          const { invoke } = await import("@tauri-apps/api/core");
          const info = await invoke<{ path: string; name: string; size: number }>("rename_file", { path, name });
          if (doc) doc = { ...doc, id: info.path, path: info.path, name: info.name };
          void updateTitle();
        } catch (error) {
          showToast(typeof error === "string" ? error : "The file could not be renamed.");
        }
      },
    };
  }

  function revealFile() {
    if (doc?.path && !doc.untitled) void revealPath(doc.path, (message) => showToast(message));
  }

  function openDefault() {
    if (doc?.path && !doc.untitled) void openWithDefaultApp(doc.path, (message) => showToast(message));
  }

  function askGoToPage() {
    if (doc?.kind !== "pdf" || !pdfWorkspace) return;
    const info = pdfWorkspace.pageInfo();
    prompt = {
      title: "Go to Page",
      label: `Page (1–${info.pages})`,
      value: String(info.page),
      confirm: "Go",
      type: "number",
      stem: false,
      max: info.pages,
      run: (value) => {
        const number = Number.parseInt(value, 10);
        if (Number.isFinite(number)) pdfWorkspace?.goToPage(number);
      },
    };
  }

  function titleMenu(x: number, y: number) {
    const real = !!doc?.path && !doc.untitled;
    openMenu(x, y, [
      { label: ACTIONS.rename, icon: "tag", disabled: !real, action: renameFile },
      { label: revealLabel(document.documentElement.dataset.os ?? "macos"), icon: "folder", disabled: !real, action: revealFile },
      // The Document toolbar has no button for this; the title menu, Search and the canvas menu do (2.7).
      ...(doc?.kind === "document" ? [{ label: ACTIONS.openInDefaultApp, disabled: !real, action: openDefault }] : []),
      { label: "Copy Path", icon: "copy", disabled: !real, action: () => doc?.path && void copyPath(doc.path) },
      { separator: true },
      { label: ACTIONS.revert, icon: "undo", disabled: !menuState.revert, action: revertNow },
    ]);
  }

  /** The section tabs: <kind> opens the workspace's Tools, View opens zoom and paging. */
  function tabMenu(next: "pdf" | "media" | "view" | "transform" | "help", anchor: DOMRect) {
    if (next === "help") {
      openHelp();
      return;
    }
    filePanelOpen = false;
    if (mode === "media" && next === "media") {
      mediaWorkspace?.focusTrim();
      return;
    }
    const x = anchor.left;
    const y = anchor.bottom + 4;
    if (next === "transform") {
      // Rows carry no icons: the wand marks the Transform tab, not its items (2.11 R3).
      openMenu(x, y, transformMenu<MenuItem>(
        doc?.kind,
        (def) => ({ label: def.label, action: () => fileWorkspace?.runTransform(def.id) }),
        () => ({ separator: true }),
        doc?.ext ?? "",
        (label, children) => ({ label, items: children }),
      ));
      return;
    }
    if (next === "view") {
      const zoom = menuState.zoom;
      openMenu(x, y, [
        { label: "Actual Size", disabled: !zoom.includes("actual"), action: () => handleMenu("zoom-actual") },
        { label: "Zoom In", icon: "zoom", disabled: !zoom.includes("in"), action: () => handleMenu("zoom-in") },
        { label: "Zoom Out", icon: "magnifying-glass-minus", disabled: !zoom.includes("out"), action: () => handleMenu("zoom-out") },
        { label: "Zoom to Fit", icon: "fit", disabled: !zoom.includes("fit"), action: () => handleMenu("zoom-fit") },
        { separator: true },
        ...(doc?.kind === "text"
          ? [{ label: ACTIONS.goToLine, shortcut: isMac ? "⌥⌘G" : "Ctrl+Alt+G", action: () => fileWorkspace?.goToLine() }]
          : [{ label: "Go to Page…", disabled: !menuState.goToPage, action: askGoToPage }]),
        ...(doc && doc.kind !== "pdf" && doc.kind !== "media" && doc.kind !== "image"
          ? [
              { separator: true },
              {
                label: "File Info",
                checked: fileWorkspace?.isInspectorOpen() ?? false,
                role: "checkbox" as const,
                shortcut: isMac ? "⌘I" : "Ctrl+I",
                action: () => fileWorkspace?.toggleInspector(),
              },
            ]
          : []),
      ]);
      return;
    }
    const tools = toolsFor(doc?.kind);
    if (!tools.length) {
      openMenu(x, y, [{ label: "No tools for this file", disabled: true, action: () => {} }]);
      return;
    }
    openMenu(
      x,
      y,
      toolMenu<MenuItem>(
        doc?.kind,
        tools,
        (id) => ({ label: TOOL_LABELS[id] ?? id, icon: TOOL_ICONS[id], danger: DANGER_TOOLS.has(id), action: () => runTool(id) }),
        () => ({ separator: true }),
      ),
    );
  }

  function toolsFor(kind: string | undefined): string[] {
    return kind ? TOOL_IDS[kind] ?? [] : [];
  }

  function runTool(id: string) {
    if (doc?.kind === "pdf") pdfWorkspace?.runTool(id);
    else if (doc?.kind === "image" || doc?.kind === "archive") fileWorkspace?.runTool(id);
  }

  // ---- Menu bar enabled states: sent whenever this window is focused or changes ----

  let windowFocused = false;
  let imageHistory: { undo: string | null; redo: string | null; edited: boolean } = { undo: null, redo: null, edited: false };

  $: menuState = buildMenuState(doc, mode, batchMode, $unsavedState, doc?.kind === "pdf" ? pdfHistory : imageHistory, mediaUndoName, mediaRedoName);
  $: if (windowFocused) void sendMenuState(menuState);

  function buildMenuState(
    current: Doc | null,
    currentMode: typeof mode,
    batching: boolean,
    unsaved: boolean,
    image: typeof imageHistory,
    mediaUndo: string | null,
    mediaRedo: string | null,
  ) {
    const caps = current ? capabilitiesFor(current.kind, current.ext) : generatorMode ? capabilitiesFor("generator") : null;
    const real = !!current?.path && !current.untitled;
    const pdf = current?.kind === "pdf";
    const textual = current?.kind === "text" || current?.kind === "table" || generatorMode;
    const edited = unsaved || image.edited || mediaUndo !== null;
    return {
      home: currentMode === "start" && !batching && !generatorMode,
      save: !!caps && caps.save !== "none",
      saveCopy: !!caps && caps.saveCopy,
      export: !!caps?.export,
      revert: !!current && !!caps?.revert && edited,
      print: isPrintable,
      rename: real,
      reveal: real,
      find: pdf || current?.kind === "table" || current?.kind === "text",
      findStep: pdf,
      findReplace: current?.kind === "text",
      goToPage: pdf,
      goToLine: current?.kind === "text",
      zoom: pdf
        ? ["actual", "in", "out", "fit"]
        : current?.kind === "image"
          ? ["actual", "fit"]
          : current?.kind === "text" || current?.kind === "document"
            ? ["actual", "in", "out"]
            : [],
      // Text fields keep their own Undo, so Undo stays available wherever you can type.
      // The step's name ("Crop") makes the menu read "Undo Crop".
      undo: textual ? "" : current?.kind === "image" || pdf ? image.undo : current?.kind === "media" ? mediaUndo : null,
      redo: textual ? "" : current?.kind === "image" || pdf ? image.redo : current?.kind === "media" ? mediaRedo : null,
      tools: toolsFor(current?.kind),
      transforms: caps?.transforms ?? [],
    };
  }

  async function sendMenuState(state: ReturnType<typeof buildMenuState>) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_menu_state", { state });
    } catch {
      // Browser preview: no menu bar.
    }
  }

  function nativeMenuItems(target?: Element) {
    if (target?.closest(".generator")) {
      return [
        { label: ACTIONS.export, icon: "save", action: () => void generatorRef?.savePrimary() },
        { separator: true },
        { label: ACTIONS.open, icon: "open", action: () => openFileDialog() },
      ];
    }
    if (target?.closest(".batchworkspace") || batchMode) {
      return [
        { label: "Back to Home", icon: "back", disabled: batchBusy, action: closeBatch },
        { label: ACTIONS.open, icon: "open", disabled: batchBusy, action: () => openFileDialog() },
      ];
    }
    if (doc?.kind === "media") {
      return [
        { label: ACTIONS.export, icon: "export", action: () => mediaWorkspace?.exportCopy() },
        { label: ACTIONS.saveCopy, icon: "save", action: () => mediaWorkspace?.saveCopyFile() },
        { label: "Trim", icon: "split", action: () => mediaWorkspace?.focusTrim() },
        { separator: true },
        { label: "Undo", icon: "undo", action: () => mediaWorkspace?.undo() },
        { label: "Redo", icon: "redo", action: () => mediaWorkspace?.redo() },
        { separator: true },
        { label: ACTIONS.getInfo, icon: "info", action: () => openFilePanel("info") },
        { label: ACTIONS.closeWindow, icon: "close", action: () => void closeFile() },
      ];
    }
    const row = target?.closest(".file-row") as HTMLElement | null;
    if (row?.dataset.path) {
      const path = row.dataset.path;
      return [
        { label: ACTIONS.openFile, icon: "open", action: () => void openPath(path) },
        { label: revealLabel(document.documentElement.dataset.os ?? "macos"), icon: "folder", action: () => void revealPath(path, (message) => showToast(message)) },
        { label: "Copy Path", icon: "copy", action: () => void copyPath(path) },
        { separator: true },
        { label: "Remove from Recent Files", icon: "close", action: () => void removeRecent(path) },
      ];
    }
    if (doc) {
      return [
        { label: ACTIONS.save, icon: "save", action: () => saveNow() },
        { label: ACTIONS.saveCopy, icon: "save", action: () => saveCopyNow() },
        { label: ACTIONS.export, icon: "export", action: () => exportNow() },
        { label: ACTIONS.revert, icon: "undo", action: () => revertNow() },
        { separator: true },
        { label: ACTIONS.print, icon: "print", action: () => void printCurrent() },
        { separator: true },
        { label: ACTIONS.getInfo, icon: "info", action: () => openFilePanel("info") },
        { label: ACTIONS.closeWindow, icon: "close", action: () => void closeFile() },
      ];
    }
    return [
      { label: ACTIONS.open, icon: "open", action: () => openFileDialog() },
      { label: ACTIONS.new, icon: "plus", action: openNew },
      { separator: true },
      { label: ACTIONS.combinePdfs, icon: "combine", action: () => openCombine() },
      { label: ACTIONS.batch, icon: "image", action: () => startBatch() },
      { label: ACTIONS.compressFiles, icon: "file-zip", action: () => void compressFiles() },
    ];
  }

  function handleNativeContextMenu(event: MouseEvent) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    event.preventDefault();
    const editable = target.closest("input, textarea, [contenteditable='true']") as HTMLElement | null;
    openMenu(event.clientX, event.clientY, editable ? editMenuItems(editable) : nativeMenuItems(target ?? undefined));
  }

  function handleKeydown(event: KeyboardEvent) {
    if (paletteOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSearch();
      }
      return;
    }
    if (event.key === "F11") {
      event.preventDefault();
      toggleFullscreen();
      return;
    }
    if (event.key === "F1") {
      event.preventDefault();
      openHelp();
      return;
    }
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const target = event.target as HTMLElement | null;
      const rect = target?.getBoundingClientRect();
      const editable = target?.matches("input, textarea, [contenteditable='true']") ? target : null;
      openMenu(rect ? rect.left + 8 : 24, rect ? rect.top + 8 : 24, editable ? editMenuItems(editable) : nativeMenuItems(target ?? undefined));
      return;
    }

    const mod = event.metaKey || event.ctrlKey;
    if (!mod) {
      if (event.key === "Escape") {
        if (formatsOpen) formatsOpen = false;
        else if (helpOpen) helpOpen = false;
        else if (filePanelOpen) filePanelOpen = false;
        return;
      }
      const target = event.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (
        !typing &&
        !filePanelOpen &&
        !formatsOpen &&
        !helpOpen &&
        mode === "pdf" &&
        doc?.kind === "pdf"
      ) {
        if (event.key === "ArrowLeft" || event.key === "PageUp") {
          event.preventDefault();
          pdfWorkspace?.prevPage();
        } else if (event.key === "ArrowRight" || event.key === "PageDown") {
          event.preventDefault();
          pdfWorkspace?.nextPage();
        }
      }
      return;
    }

    const key = event.key.toLowerCase();
    if (key === "i" && !event.shiftKey && !event.altKey && doc && doc.kind !== "pdf" && doc.kind !== "media" && doc.kind !== "image") {
      event.preventDefault();
      fileWorkspace?.toggleInspector();
      return;
    }
    if (key === "v" && event.shiftKey && !isEditableFocus()) {
      event.preventDefault();
      void newFromClipboard();
      return;
    }
    if (key === "f" && mode === "pdf" && doc?.kind === "pdf") {
      event.preventDefault();
      void pdfWorkspace?.find();
      return;
    }
    if (key === "p") {
      event.preventDefault();
      void printCurrent();
      return;
    }

    // macOS gets the remaining shortcuts from the real menu bar.
    if ((document.documentElement.dataset.os ?? "macos") === "macos") return;

    if (key === "k") {
      event.preventDefault();
      openSearch();
    } else if (key === "n" && !event.shiftKey) {
      event.preventDefault();
      openNew();
    } else if (key === "o") {
      event.preventDefault();
      openFileDialog();
    } else if (key === "s") {
      event.preventDefault();
      if (event.shiftKey) saveCopyNow();
      else saveNow();
    } else if (key === "z") {
      if (isEditableFocus()) return;
      event.preventDefault();
      if (mode === "media") {
        if (event.shiftKey) mediaWorkspace?.redo();
        else mediaWorkspace?.undo();
      } else if (doc?.kind === "image") {
        if (event.shiftKey) fileWorkspace?.redo();
        else fileWorkspace?.undo();
      }
    } else if (key === "e" && event.shiftKey) {
      event.preventDefault();
      exportNow();
    } else if (key === "w") {
      event.preventDefault();
      if (mode === "pdf" || mode === "media") closeFile();
      else closeWindow();
    }
  }

  async function toggleFullscreen() {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      await win.setFullscreen(!(await win.isFullscreen()));
    } catch {
      // Browser preview.
    }
  }

  async function closeWindow() {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {
      // Browser preview.
    }
  }

  function goStart() {
    diskWatcher.stop();
    diskChanged = false;
    diskMissing = false;
    batchMode = false;
    batchKind = null;
    batchSeedPaths = [];
    batchBusy = false;
    mode = "start";
    doc = null;
    page = 1;
    filePanelOpen = false;
    updateTitle();
  }

  function openFilePanel(initialTab: "open" | "recent" | "info" = "open") {
    fileTab = initialTab;
    filePanelOpen = true;
  }

  function toggleFilePanel() {
    if (filePanelOpen) filePanelOpen = false;
    else openFilePanel("open");
  }

  async function saveNow() {
    if (generatorMode) {
      void generatorRef?.savePrimary();
      return;
    }
    if (mode === "start") {
      showToast("Open a file first.");
      return;
    }
    if (mode === "media") {
      // Video and audio edits are written as a new file; Save leads to Export.
      mediaWorkspace?.exportCopy();
      return;
    }
    diskWatcher.beginSave();
    try {
      if (doc?.kind === "pdf" && doc.path) {
        await pdfWorkspace?.save();
      } else if (doc) {
        await fileWorkspace?.save();
      }
    } finally {
      await diskWatcher.endSave(doc?.path && !doc.untitled ? doc.path : undefined);
    }
  }

  /** Save a Copy… (⇧⌘S): a new file with the current content; this window keeps the original. */
  function saveCopyNow() {
    if (generatorMode) {
      void generatorRef?.savePrimary();
    } else if (mode === "media") {
      mediaWorkspace?.saveCopyFile();
    } else if (doc?.kind === "pdf" && doc.path) {
      void pdfWorkspace?.saveCopy();
    } else if (doc && doc.kind !== "pdf") {
      void fileWorkspace?.saveCopy();
    } else {
      showToast("Open a file first.");
    }
  }

  /** Export… (⇧⌘E): another format. */
  function exportNow() {
    if (generatorMode) void generatorRef?.savePrimary();
    else if (mode === "media") mediaWorkspace?.exportCopy();
    else if (mode === "pdf" && doc && doc.kind !== "pdf") void fileWorkspace?.exportFile();
    else if (doc?.kind === "pdf") pdfWorkspace?.exportMenu(window.innerWidth / 2 - 120, 96);
    else showToast("Open a file first.");
  }

  /** Revert to Original: drop the edits; Undo brings them back where the workspace allows. */
  async function revertNow() {
    diskWatcher.beginSave();
    try {
      if (mode === "media") mediaWorkspace?.revert();
      else if (doc && doc.kind !== "pdf") await fileWorkspace?.revert();
      else if (doc?.kind === "pdf") await pdfWorkspace?.revert();
      else showToast("Open a file first.");
      diskChanged = false;
    } finally {
      await diskWatcher.endSave(doc?.path && !doc.untitled ? doc.path : undefined);
    }
  }

  async function closeFile() {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {
      goStart();
    }
  }
</script>

<svelte:head><title>EditFiles</title></svelte:head>
<svelte:window onkeydown={handleKeydown} />
<ContextMenu />

{#if settingsMode}
  <SettingsWindow />
{:else}
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="app" oncontextmenu={handleNativeContextMenu}>
  <ShellBar
    mode={batchMode ? "batch" : generatorMode ? "generator" : mode}
    active={activeSection}
    fileName={batchMode ? "Batch" : generatorMode ? templatesTitle : doc?.name ?? ""}
    fileKind={doc?.kind ?? "other"}
    fileIcon={iconForKind(doc?.kind ?? "other", doc?.ext ?? "")}
    workspaceLabel={batchMode ? "Batch" : generatorMode ? "Templates" : doc ? kindLabel(doc.kind) : ""}
    showHistory={!batchMode && doc?.kind === "media"}
    edited={$unsavedState}
    showView={!!doc}
    showTransform={transformsFor(doc?.kind, doc?.ext ?? "").length > 0}
    canUndo={mediaCanUndo}
    canRedo={mediaCanRedo}
    saved={batchMode ? "Local only" : generatorMode ? "Live preview" : doc?.kind === "media" ? mediaStatus.saved : ""}
    onStart={batchMode ? closeBatch : goStart}
    onFile={batchMode ? openFileDialog : toggleFilePanel}
    onTab={tabMenu}
    onTitleMenu={titleMenu}
    onUndo={handleMediaUndo}
    onRedo={handleMediaRedo}
    onSearch={openSearch}
    onHelp={openHelp}
  />

  <main class="main">
    {#if batchMode}
      <BatchWorkspace
        bind:this={batchWorkspace}
        kind={batchKind}
        seedPaths={batchSeedPaths}
        host={batchHost}
        onHome={closeBatch}
        onBusyChange={(busy: boolean) => (batchBusy = busy)}
        showFooter={false}
      />
    {:else if generatorMode}
      <GeneratorWorkspace
        bind:this={generatorRef}
        host={generatorHost}
        onTitle={(title) => {
          templatesTitle = title;
          void updateTitle();
        }}
      />
    {:else if mode === "start"}
      <section class="start home">
        <div class="start-inner">
          <div class="home-actions">
            <button class="btn-primary" onclick={() => openFileDialog()}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-open" /></svg>{ACTIONS.open}
            </button>
            <button class="btn-secondary" onclick={openNew}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-plus" /></svg>{ACTIONS.new}
            </button>
          </div>
          <p class="home-drop">Drop files anywhere in this window</p>
          <button type="button" class="home-formats" onclick={openFormats}>Supported file types</button>

          <div class="section">
            <div class="section-head">
              <h2>{PLACES.recentFiles}</h2>
              {#if recents.length}
                <button class="linkbtn" onclick={clearRecents}>Clear recent files</button>
              {/if}
            </div>
            <div class="filelist">
              {#if recents.length}
                {#each recents as recent (recent.path)}
                  {@const recentExt = extensionOf(recent.name)}
                  {@const recentKind = kindForExtension(recentExt)}
                  <button class="file-row recent-row" data-path={recent.path} onclick={() => openPath(recent.path)}>
                    <span class="file-ico {recentKind}"><svg class="ico" viewBox="0 0 24 24"><use href={iconForKind(recentKind, recentExt)} /></svg></span>
                    <span class="recent-name">{recent.name}</span>
                    <span class="recent-folder" title={folderOf(recent.path)}>{displayFolder(recent.path)}</span>
                    <span class="recent-kind">{kindLabel(recentKind)}</span>
                    <span class="recent-size">{formatBytes(recent.size)}</span>
                    <span class="file-date">{formatRecentDate(recent.opened_at)}</span>
                  </button>
                {/each}
              {:else}
                <div class="filelist-empty">
                  <p>No recent files yet. Files you open appear here.</p>
                </div>
              {/if}
            </div>
          </div>

          <div class="section">
            <div class="section-head"><h2>Tools</h2></div>
            <div class="home-tools">
              <button class="home-tool" onclick={() => void newFromClipboard()}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-clipboard-text" /></svg>{ACTIONS.newFromClipboard}
              </button>
              <button class="home-tool" onclick={() => openCombine()}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-combine" /></svg>{ACTIONS.combinePdfs}
              </button>
              <button class="home-tool" onclick={() => openBatch(null)}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-stack" /></svg>{ACTIONS.batch}
              </button>
              <button class="home-tool" onclick={compressFiles}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-compress" /></svg>{ACTIONS.compressFiles}
              </button>
            </div>
          </div>
        </div>
      </section>
    {:else if doc && doc.kind === "pdf" && doc.path && pdfHost}
      {#if diskMissing}
        <div class="disk-banner" role="status">
          <span>This file was moved or deleted on disk.</span>
          <span class="disk-banner-actions">
            <button type="button" class="btn-tool" onclick={saveCopyNow}>Save a Copy…</button>
            <button type="button" class="btn-tool" onclick={() => (diskMissing = false)}>Dismiss</button>
          </span>
        </div>
      {:else if diskChanged}
        <div class="disk-banner" role="status">
          <span>This file changed on disk.</span>
          <span class="disk-banner-actions">
            <button type="button" class="btn-tool" onclick={() => void applyDiskReload()}>Reload from Disk</button>
            <button type="button" class="btn-tool" onclick={() => (diskChanged = false)}>Keep My Edits</button>
          </span>
        </div>
      {/if}
      {#key reloadNonce}
        <PdfWorkspace
          bind:this={pdfWorkspace}
          doc={{ id: doc.path, name: doc.name, ext: doc.ext, size: doc.size, pages: doc.pages }}
          host={pdfHost}
          showFooter={false}
        />
      {/key}
    {:else if doc && doc.kind === "media" && doc.path && mediaHost}
      {#if diskMissing}
        <div class="disk-banner" role="status">
          <span>This file was moved or deleted on disk.</span>
          <span class="disk-banner-actions">
            <button type="button" class="btn-tool" onclick={saveCopyNow}>Save a Copy…</button>
            <button type="button" class="btn-tool" onclick={() => (diskMissing = false)}>Dismiss</button>
          </span>
        </div>
      {:else if diskChanged}
        <div class="disk-banner" role="status">
          <span>This file changed on disk.</span>
          <span class="disk-banner-actions">
            <button type="button" class="btn-tool" onclick={() => void applyDiskReload()}>Reload from Disk</button>
            <button type="button" class="btn-tool" onclick={() => (diskChanged = false)}>Keep My Edits</button>
          </span>
        </div>
      {/if}
      {#key reloadNonce}
        <MediaWorkspace
          bind:this={mediaWorkspace}
          doc={{ id: doc.path, name: doc.name, ext: doc.ext, size: doc.size, detail: doc.detail }}
          host={mediaHost}
          onNotify={showToast}
          onStatus={handleMediaStatus}
          onHistoryState={handleMediaHistory}
        />
      {/key}
    {:else if doc && doc.kind !== "pdf" && doc.path}
      {#if diskMissing}
        <div class="disk-banner" role="status">
          <span>This file was moved or deleted on disk.</span>
          <span class="disk-banner-actions">
            <button type="button" class="btn-tool" onclick={saveCopyNow}>Save a Copy…</button>
            <button type="button" class="btn-tool" onclick={() => (diskMissing = false)}>Dismiss</button>
          </span>
        </div>
      {:else if diskChanged}
        <div class="disk-banner" role="status">
          <span>This file changed on disk.</span>
          <span class="disk-banner-actions">
            <button type="button" class="btn-tool" onclick={() => void applyDiskReload()}>Reload from Disk</button>
            <button type="button" class="btn-tool" onclick={() => (diskChanged = false)}>Keep My Edits</button>
          </span>
        </div>
      {/if}
      {#key reloadNonce}
        <FileWorkspace
          bind:this={fileWorkspace}
          doc={{ ...doc, path: doc.path }}
          onNotify={showToast}
          onAdopt={adoptUntitled}
          onHistory={(state) => (imageHistory = state)}
        />
      {/key}
    {/if}
  </main>

  <!-- 2.6: Home has no file facts or live state, so it has no status bar. -->
  {#if batchMode || generatorMode || mode !== "start"}
  <footer class="footer">
    {#if doc?.kind === "media" && mode === "media"}
      <!-- 2.6: one fact per cell, no " · " joins; the selection shows only when In/Out are set. -->
      <span class="fcell"><b>Media</b></span>
      <span class="fcell">{mediaStatus.duration}</span>
      {#if mediaStatus.dimensions}<span class="fcell">{mediaStatus.dimensions}</span>{/if}
      <span class="fcell">{mediaStatus.size}</span>
      <span class="right">
        {#if mediaStatus.hasRange}<span class="fcell">Selection {mediaStatus.selection}</span>{/if}
        {#if mediaStatus.proxy}<span class="fcell">Proxy preview</span>{/if}
        <span class="fcell">Local only</span>
        <span class="fcell">{mediaStatus.zoom}%</span>
      </span>
    {:else}
      <span class="fcell">{generatorMode ? "Templates" : doc?.kind === "pdf" ? `Page ${page} of ${pageCount}` : doc ? kindLabel(doc.kind) : "Ready"}</span>
      {#if doc}<span class="fcell">{doc.size}</span>{/if}
      <span class="right">
        {#if doc?.kind === "pdf"}<span class="fcell" role="status" aria-live="polite">{pdfStatus}</span>{/if}
        <span class="fcell">Local only</span>
        {#if doc?.kind === "pdf"}<span class="fcell">{Math.round(zoom * 100)}%</span>{/if}
      </span>
    {/if}
  </footer>
  {/if}

  {#if filePanelOpen}
    <div class="filepanel">
      <aside class="fpanel-rail">
        <button class="fpanel-back" onclick={() => (filePanelOpen = false)}>
          <svg class="ico" viewBox="0 0 24 24"><use href="#i-back" /></svg>{doc ? "Back to file" : "Back to start"}
        </button>
        <nav aria-label="File">
          <button class="fnav" class:active={fileTab === "open"} onclick={() => (fileTab = "open")}><svg class="ico" viewBox="0 0 24 24"><use href="#i-open" /></svg>Open</button>
          <button class="fnav" class:active={fileTab === "recent"} onclick={() => (fileTab = "recent")}><svg class="ico" viewBox="0 0 24 24"><use href="#i-recent" /></svg>Recent</button>
          <button class="fnav" onclick={() => { filePanelOpen = false; saveNow(); }}><svg class="ico" viewBox="0 0 24 24"><use href="#i-save" /></svg>{ACTIONS.save}</button>
          <button class="fnav" onclick={() => { filePanelOpen = false; saveCopyNow(); }}><svg class="ico" viewBox="0 0 24 24"><use href="#i-copy" /></svg>{ACTIONS.saveCopy}</button>
          <button class="fnav" onclick={() => { filePanelOpen = false; exportNow(); }}><svg class="ico" viewBox="0 0 24 24"><use href="#i-export" /></svg>{ACTIONS.export}</button>
          <button class="fnav" onclick={() => { filePanelOpen = false; revertNow(); }}><svg class="ico" viewBox="0 0 24 24"><use href="#i-undo" /></svg>{ACTIONS.revert}</button>
          <button class="fnav" onclick={printCurrent}><svg class="ico" viewBox="0 0 24 24"><use href="#i-print" /></svg>{ACTIONS.print}</button>
          <button class="fnav" class:active={fileTab === "info"} onclick={() => (fileTab = "info")}><svg class="ico" viewBox="0 0 24 24"><use href="#i-info" /></svg>Info</button>
          {#if mode === "pdf" || mode === "media"}
            <button class="fnav" onclick={closeFile}><svg class="ico" viewBox="0 0 24 24"><use href="#i-close" /></svg>{ACTIONS.closeWindow}</button>
          {/if}
        </nav>
        <div class="fpanel-bottom">Local only. Originals stay untouched.</div>
      </aside>
      <section class="fpanel-content">
        <div class="fpanel">
          {#if fileTab === "open"}
            <h1>Open</h1>
            <p class="sub">Open a file from this computer or make a new one.</p>
            <div class="fp-tiles">
              <button class="fp-tile" onclick={() => openFileDialog()}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-folder" /></svg>
                <span><b>This computer</b><span>Browse any of the 57 supported file types</span></span>
              </button>
              <button class="fp-tile" onclick={() => { filePanelOpen = false; openNew(); }}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-plus" /></svg>
                <span><b>{ACTIONS.new}</b><span>A text document, spreadsheet, PDF document, invoice, résumé and more</span></span>
              </button>
            </div>
            <h2 class="fp-h2">Recent</h2>
            <div class="filelist">
              {#if recents.length}
                {#each recents.slice(0, 6) as recent}
                  {@const recentExt = extensionOf(recent.name)}
                  {@const recentKind = kindForExtension(recentExt)}
                  <button class="file-row" data-path={recent.path} onclick={() => openPath(recent.path)}>
                    <span class="file-ico {recentKind}"><svg class="ico" viewBox="0 0 24 24"><use href={iconForKind(recentKind, recentExt)} /></svg></span>
                    <span class="file-main">
                      <b>{recent.name}</b>
                      <span class="meta">
                        <span>{kindLabel(recentKind)}</span>
                        <span>{formatBytes(recent.size)}</span>
                        {#if recent.pages}<span>{recent.pages} {recent.pages === 1 ? "page" : "pages"}</span>{/if}
                      </span>
                    </span>
                    <span class="file-date">{formatRecentDate(recent.opened_at)}</span>
                  </button>
                {/each}
              {:else}
                <div class="filelist-empty">
                  <p>No recent files yet. Files you open from this computer appear here.</p>
                </div>
              {/if}
            </div>
            <div class="fp-note">
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-shield" /></svg>
              <span><b>Nothing is uploaded.</b> EditFiles works locally and keeps your files on this computer.</span>
            </div>
          {:else if fileTab === "recent"}
            <h1>Recent files</h1>
            <p class="sub">The last 20 local files opened in EditFiles.</p>
            <div class="filelist">
              {#if recents.length}
                {#each recents as recent}
                  {@const recentExt = extensionOf(recent.name)}
                  {@const recentKind = kindForExtension(recentExt)}
                  <button class="file-row" data-path={recent.path} onclick={() => openPath(recent.path)}>
                    <span class="file-ico {recentKind}"><svg class="ico" viewBox="0 0 24 24"><use href={iconForKind(recentKind, recentExt)} /></svg></span>
                    <span class="file-main">
                      <b>{recent.name}</b>
                      <span class="meta">
                        <span>{kindLabel(recentKind)}</span>
                        <span>{formatBytes(recent.size)}</span>
                        {#if recent.pages}<span>{recent.pages} {recent.pages === 1 ? "page" : "pages"}</span>{/if}
                      </span>
                    </span>
                    <span class="file-date">{formatRecentDate(recent.opened_at)}</span>
                  </button>
                {/each}
              {:else}
                <div class="filelist-empty">
                  <p>No recent files recorded yet. Open a file from this computer to populate this list.</p>
                </div>
              {/if}
            </div>
          {:else}
            <h1>Info</h1>
            <p class="sub">{doc ? "Details for this window and local build." : "Local desktop suite information."}</p>
            <dl class="propgrid">
              {#if doc}
                <dt>File</dt><dd>{doc.name}</dd>
                <dt>Workspace</dt><dd>{kindLabel(doc.kind)}</dd>
                <dt>Format</dt><dd>{doc.ext.toUpperCase()}</dd>
                <dt>Size</dt><dd>{doc.size}</dd>
                {#if doc.kind === "pdf"}
                  <dt>Pages</dt><dd>{pageCount}</dd>
                {/if}
                {#if doc.path && !doc.untitled}<dt>Location</dt><dd>{doc.path}</dd>{/if}
              {/if}
              <dt>Version</dt><dd>EditFiles {RELEASE.version.replace(/-.*$/, "")}</dd>
              <dt>Network</dt><dd>Local only — no account, upload or telemetry</dd>
              <dt>Bundled engines</dt><dd>Typst (documents), FFmpeg (media), and libarchive (RAR)</dd>
              <dt>Write safety</dt><dd>Originals are never overwritten</dd>
            </dl>
            <div class="fp-tiles">
              <button class="fp-tile" onclick={openFormats}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-list" /></svg>
                <span><b>Supported file types</b><span>Search all 57 formats and current engine boundaries</span></span>
              </button>
              <button class="fp-tile" onclick={openHelp}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-help" /></svg>
                <span><b>Help and shortcuts</b><span>Workspaces, keyboard shortcuts and known limits</span></span>
              </button>
            </div>
          {/if}
        </div>
      </section>
    </div>
  {/if}

  {#if prompt}
    <PromptDialog
      title={prompt.title}
      label={prompt.label}
      value={prompt.value}
      confirmLabel={prompt.confirm}
      inputType={prompt.type}
      min={prompt.type === "number" ? 1 : undefined}
      max={prompt.max}
      selectStem={prompt.stem}
      onConfirm={prompt.run}
      onClose={() => (prompt = null)}
    />
  {/if}
  {#if combineOpen}
    <CombinePdfs paths={combineSeed} onNotify={showToast} onClose={() => (combineOpen = false)} />
  {/if}
  {#if newOpen}
    <NewChooser onCreate={createNew} onClipboard={() => void newFromClipboard()} onClose={() => (newOpen = false)} />
  {/if}

  {#if formatsOpen}
    <FormatsDialog onClose={() => (formatsOpen = false)} />
  {/if}

  {#if helpOpen}
    <HelpDialog
      initialSection={helpSection}
      {isMac}
      onClose={() => (helpOpen = false)}
      onOpenFormats={openFormats}
    />
  {/if}

  {#if paletteOpen}
    <div
      class="palette-scrim"
      role="presentation"
      onclick={closeSearch}
      onkeydown={(event) => {
        if (event.key === "Escape") closeSearch();
      }}
    >
      <div
        class="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        tabindex="-1"
        onclick={(event) => event.stopPropagation()}
        onkeydown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") closeSearch();
        }}
      >
        <div class="palette-input">
          <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-search" /></svg>
          <input
            bind:this={searchInput}
            bind:value={paletteQuery}
            oninput={() => (paletteIndex = 0)}
            onkeydown={paletteKeydown}
            placeholder="Search commands"
            aria-label="Search commands"
            autocomplete="off"
            spellcheck="false"
          />
          <kbd>esc</kbd>
        </div>
        <div class="palette-list" role="listbox" aria-label="Actions">
          {#if filteredActions.length}
            {#each filteredActions as action, index}
              <button
                type="button"
                class="palette-item"
                class:selected={index === paletteIndex}
                role="option"
                aria-selected={index === paletteIndex}
                onmouseenter={() => (paletteIndex = index)}
                onclick={() => runPaletteAction(action)}
              >
                <span class="palette-label">{action.label}</span>
                {#if action.detail}<span class="palette-detail">{action.detail}</span>{/if}
                {#if action.shortcut}<kbd>{action.shortcut}</kbd>{/if}
              </button>
            {/each}
          {:else}
            <p class="palette-empty">No matching action. Try “export”, “page” or “theme”.</p>
          {/if}
        </div>
        <div class="palette-foot">
          <span><kbd>↑↓</kbd> move</span>
          <span><kbd>↵</kbd> run</span>
          <span><kbd>esc</kbd> close</span>
        </div>
      </div>
    </div>
  {/if}

  <div
    class="toast"
    class:show={toastShow}
    class:has-actions={toastActions.length > 0}
    role="status"
    aria-live="polite"
    onmouseenter={() => clearTimeout(toastTimer)}
    onmouseleave={scheduleToastHide}
    onfocusin={() => clearTimeout(toastTimer)}
    onfocusout={scheduleToastHide}
  >
    <span>{toastMsg}</span>
    {#if toastActions.length}
      <span class="toast-actions">
        {#each toastActions as action (action.label)}
          <button type="button" onclick={() => runToastAction(action)}>{action.label}</button>
        {/each}
      </span>
    {/if}
  </div>
</div>
{/if}
