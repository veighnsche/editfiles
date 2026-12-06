<script lang="ts">
  import { onMount, tick } from "svelte";
  import ShellBar from "../lib/ShellBar.svelte";
  import { formatBytes } from "../lib/format";
  import FileWorkspace from "../lib/FileWorkspace.svelte";
  import GeneratorWorkspace from "../lib/workspaces/generator/GeneratorWorkspace.svelte";
  import NewChooser from "../lib/NewChooser.svelte";
  import type { NewChoice } from "../lib/newChoices";
  import { createTauriGeneratorHost } from "../lib/platform/tauri/generatorHost";
  import {
    createPdfTextLayer,
    highlightPdfTextLayer,
    loadPdfJs,
    renderPdfPageDataUrl,
    renderPdfThumbnail,
    searchPdfText,
  } from "../lib/pdf/pdfjs";
  import BatchWorkspace from "../lib/workspaces/batch/BatchWorkspace.svelte";
  import { createTauriBatchHost } from "../lib/platform/tauri/batchHost";
  import FormatsDialog from "../lib/FormatsDialog.svelte";
  import HelpDialog from "../lib/HelpDialog.svelte";
  import MediaWorkspace from "../lib/workspaces/media/MediaWorkspace.svelte";
  import { createTauriMediaHost } from "../lib/platform/tauri/mediaHost";
  import { addCloseGuard, confirmDiscard, setSaveHandler, unsavedState } from "../lib/platform/tauri/closeGuard";
  import { besideSource, folderOf, revealPath, writtenFileActions } from "../lib/platform/tauri/paths";
  import { ACTIONS, revealLabel } from "../lib/vocabulary";
  import type { ToastAction } from "../lib/workspaces/capabilities";
  import type { MediaHost } from "../lib/workspaces/media/contracts";
  import PdfWorkspace from "../lib/workspaces/pdf/PdfWorkspace.svelte";
  import { createTauriPdfHost } from "../lib/platform/tauri/pdfHost";
  import ContextMenu from "../lib/ContextMenu.svelte";
  import { openMenu } from "../lib/menu";
  import { editMenuItems } from "../lib/desk/editMenu";
  import type { MediaStatus } from "../lib/media/media";
  import {
    batchKindForPath,
    type BatchKind,
    type BatchScan,
  } from "../lib/batch/batch";

  type Op =
    | { type: "compress"; from: string; to: string }
    | { type: "sign" }
    | { type: "export"; format: string; size: string };
  type Entry = Op | { type: "open" };
  type ExportOption = { id: string; format: string; size: string; desc: string };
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
    sample?: boolean;
    detail?: string;
    entries?: string[];
    /** A new document not saved anywhere yet; its first Save asks where. */
    untitled?: boolean;
  };
  type BootDoc =
    | { kind: "sample"; id: string }
    | {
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

  const docs: Doc[] = [
    {
      id: "invoice-march",
      name: "Invoice-March.pdf",
      kind: "pdf",
      ext: "pdf",
      size: "84 KB",
      pages: 3,
      modified: "Today, 12:03",
      sample: true,
    },
    {
      id: "signed-contract",
      name: "Signed-contract.pdf",
      kind: "pdf",
      ext: "pdf",
      size: "46 KB",
      pages: 1,
      modified: "Mar 8",
      sample: true,
    },
  ];

  const SUPPORTED_EXTENSIONS = [
    "pdf", "docx", "doc", "odt", "rtf", "txt", "md", "epub",
    "xlsx", "xls", "ods", "csv", "tsv", "pptx", "ppt", "odp",
    "jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif", "tiff", "tif", "bmp", "svg",
    "ico", "psd",
    "mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma",
    "mp4", "mov", "webm", "avi", "mkv", "m4v", "wmv", "flv", "mpeg", "mpg",
    "json", "xml", "yaml", "yml", "sql", "html", "htm", "css", "js", "ts", "py", "rs", "sh",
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
    return {
      pdf: "PDF",
      image: "Image",
      table: "Table",
      text: "Text",
      media: "Media",
      archive: "Archive",
      font: "Font",
      document: "Document",
      other: "Inspector",
    }[kind];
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

  function presetsFor(target: Doc | null) {
    if (target?.id === "signed-contract") {
      return [
        { size: "24 KB", title: "Smaller file", desc: "Best for email" },
        { size: "32 KB", title: "Balanced", desc: "Good quality" },
        { size: "40 KB", title: "Best quality", desc: "Almost original" },
      ];
    }
    return [
      { size: "41 KB", title: "Smaller file", desc: "Best for email" },
      { size: "58 KB", title: "Balanced", desc: "Good quality" },
      { size: "78 KB", title: "Best quality", desc: "Almost original" },
    ];
  }

  function bootDoc(): Doc | null {
    if (typeof window === "undefined") return null;
    const injected = (window as { __EF_DOC?: unknown }).__EF_DOC;

    if (injected && typeof injected === "object") {
      const boot = injected as BootDoc;
      if (boot.kind === "file") return docFromFile(boot);
      if (boot.kind === "sample") {
        return docs.find((item) => item.id === boot.id) ?? null;
      }
    }

    if (typeof injected === "string") {
      return docs.find((item) => item.id === injected) ?? null;
    }

    const requested = new URLSearchParams(window.location.search).get("doc");
    return docs.find((item) => item.id === requested) ?? null;
  }

  const initialDoc = bootDoc();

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

  function bootPdfTool(): "combine" | "split" | "rotate" | "sign" | null {
    if (typeof window === "undefined") return null;
    const tool = (window as { __EF_PDF_TOOL?: unknown }).__EF_PDF_TOOL;
    return tool === "combine" || tool === "split" || tool === "rotate" || tool === "sign" ? tool : null;
  }

  let mode: "start" | "pdf" | "media" = initialDoc
    ? initialDoc.kind === "media"
      ? "media"
      : "pdf"
    : "start";
  let doc: Doc | null = initialDoc;
  let tab: "pdf" | "view" | "help" = "pdf";
  let page = 1;
  let filePanelOpen = false;
  let fileTab: "open" | "recent" | "info" = "open";
  let formatsOpen = false;
  let helpOpen = false;
  let helpSection: "guide" | "shortcuts" | "limits" = "guide";
  let pdfPanelOpen = false;
  let exportPanelOpen = false;
  let pdfTool = bootPdfTool();
  let combinePaths: string[] = [];
  let splitMode: "each" | "range" = "each";
  let splitRange = "1";
  let rotateAngle = 90;
  let rotateAllPages = false;
  let fileSize = initialDoc?.size ?? "84 KB";
  let saved = initialDoc?.path ? "Opened just now" : "Sample";
  let ops: Op[] = [];
  let redoOps: Op[] = [];
  let compressPresets = presetsFor(initialDoc);
  let compressPreset = compressPresets[1].size;
  let quality = 72;
  let exportSelection = "pdf";
  let recents: RecentDoc[] = [];
  let theme: "light" | "dark" = "light";
  let toastMsg = "";
  let toastActions: ToastAction[] = [];
  let toastShow = false;
  let toastTimer: number | undefined;
  let history: Entry[] = [{ type: "open" }];
  let pdfDoc: PdfDocumentProxy | null = null;
  let pdfjsLib: typeof import("pdfjs-dist") | null = null;
  let renderedPages: Record<number, string> = {};
  let renderedPageOrder: number[] = [];
  let printPages: string[] = [];
  let thumbnails: Record<number, string> = {};
  let renderError = "";
  let zoom = 1;
  let renderPageEl: HTMLElement | undefined;
  let textLayerEl: HTMLDivElement | undefined;
  let activeTextLayer: { cancel: () => void } | null = null;
  let textLayerSeq = 0;
  let pdfFindOpen = false;
  let pdfFindQuery = "";
  let pdfFindTimer: ReturnType<typeof setTimeout> | undefined;
  let pdfFindHits: Array<{ page: number; item: number; offset: number }> = [];
  let pdfFindIndex = 0;
  let pdfFindBusy = false;
  let pdfFindSeq = 0;
  let pdfFindInput: HTMLInputElement | undefined;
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
      }
    | undefined;
  let pdfWorkspace:
    | {
        find: () => Promise<void>;
        zoomIn: () => void;
        zoomOut: () => void;
        fit: () => void;
        print: () => Promise<void>;
        saveCopy: () => Promise<void>;
        nextPage: () => void;
        prevPage: () => void;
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

  function handleMediaHistory(next: { canUndo: boolean; canRedo: boolean }) {
    mediaCanUndo = next.canUndo;
    mediaCanRedo = next.canRedo;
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
  $: paletteActions = [
    {
      id: "open",
      label: "Open a file…",
      detail: "Choose any supported file from this computer",
      shortcut: isMac ? "⌘O" : "Ctrl+O",
      run: () => openFileDialog(),
    },
    ...(!generatorMode
      ? [
          {
            id: "new",
            label: ACTIONS.new,
            detail: "Text, spreadsheet, PDF document or a template",
            shortcut: isMac ? "⌘N" : "Ctrl+N",
            run: openNew,
          },
        ]
      : []),
    ...(!doc && !generatorMode && !batchMode
      ? [
          {
            id: "batch-images",
            label: "Batch images…",
            detail: "Resize or convert many images without opening one first",
            run: () => openBatch("images"),
          },
          {
            id: "batch-media",
            label: "Batch media…",
            detail: "Compress, resize, rotate, speed or convert many media files",
            run: () => openBatch("media"),
          },
        ]
      : []),
    ...(isPrintable
      ? [
          {
            id: "print",
            label: "Print…",
            detail: "Open the system print dialog",
            shortcut: isMac ? "⌘P" : "Ctrl+P",
            run: printCurrent,
          },
        ]
      : []),
    ...(mode === "pdf" && doc?.kind === "pdf"
      ? [
          {
            id: "export",
            label: ACTIONS.export,
            detail: isRealDoc ? "PDF, PNG, JPG or text" : "Sample export",
            shortcut: isMac ? "⇧⌘E" : "Ctrl+Shift+E",
            run: openExport,
          },
          {
            id: "close",
            label: "Close window",
            detail: "The original stays untouched",
            shortcut: isMac ? "⌘W" : "Ctrl+W",
            run: closeFile,
          },
          ...(page > 1
            ? [
                {
                  id: "previous-page",
                  label: "Previous page",
                  detail: `Page ${page - 1}`,
                  run: () => selectPage(Math.max(1, page - 1)),
                },
              ]
            : []),
          ...(page < pageCount
            ? [
                {
                  id: "next-page",
                  label: "Next page",
                  detail: `Page ${page + 1}`,
                  run: () => selectPage(Math.min(pageCount, page + 1)),
                },
              ]
            : []),
          { id: "zoom-in", label: "Zoom in", run: zoomIn },
          { id: "zoom-out", label: "Zoom out", run: zoomOut },
          { id: "fit-page", label: "Fit page", run: fitPage },
          ...(ops.length
            ? [{ id: "undo", label: "Undo last step", run: undo }]
            : []),
          ...(redoOps.length
            ? [{ id: "redo", label: "Redo last step", run: redo }]
            : []),
        ]
      : []),
    ...(mode === "pdf" && doc && doc.kind !== "pdf"
      ? [
          {
            id: "close",
            label: "Close window",
            detail: "The original stays untouched",
            shortcut: isMac ? "⌘W" : "Ctrl+W",
            run: closeFile,
          },
        ]
      : []),
    ...(mode === "media"
      ? [
          {
            id: "export",
            label: "Export a trimmed copy…",
            detail: "Writes a new file from the current working copy and range",
            shortcut: isMac ? "⇧⌘E" : "Ctrl+Shift+E",
            run: openExport,
          },
          {
            id: "close",
            label: "Close window",
            detail: "The original stays untouched",
            shortcut: isMac ? "⌘W" : "Ctrl+W",
            run: closeFile,
          },
          ...(mediaCanUndo
            ? [{ id: "undo", label: "Undo last step", run: handleMediaUndo }]
            : []),
          ...(mediaCanRedo
            ? [{ id: "redo", label: "Redo last step", run: handleMediaRedo }]
            : []),
        ]
      : []),
    {
      id: "formats",
      label: "Supported file types",
      detail: "View all 57 formats and current engine status",
      run: openFormats,
    },
    {
      id: "theme",
      label: "Switch appearance",
      detail: theme === "dark" ? "Use the light theme" : "Use the dark theme",
      run: toggleTheme,
    },
    { id: "help", label: "Help topics", run: openHelp },
    { id: "shortcuts", label: "Keyboard shortcuts", run: openShortcuts },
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

  $: history = [{ type: "open" }, ...ops];
  $: activeSection = (helpOpen
    ? "help"
    : batchMode
      ? "batch"
      : filePanelOpen
        ? "file"
        : mode === "pdf"
          ? tab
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
  $: pdfHost = doc && doc.kind === "pdf" && doc.path
    ? createTauriPdfHost({
        path: doc.path,
        name: doc.name,
        notify: showToast,
        initialPage: 1,
        initialZoom: 1,
        onView: (nextPage, nextZoom) => {
          page = nextPage;
          zoom = nextZoom;
        },
        onPages: (pages) => {
          if (doc && doc.pages !== pages) doc = { ...doc, pages };
        },
      })
    : null;
  $: isRealDoc = !!doc?.path;
  $: exportOptions = (isRealDoc
    ? [
        { id: "pdf", format: "PDF", size: "Original copy", desc: "Exact copy of this file" },
        { id: "png", format: "PNG", size: "Current page", desc: "High-resolution page image" },
        { id: "jpg", format: "JPG", size: "Current page", desc: "Smaller page image" },
        { id: "txt", format: "Text", size: "All pages", desc: "Selectable text only" },
      ]
    : [
        { id: "pdf", format: "PDF", size: fileSize, desc: "Same as the working file" },
        { id: "png", format: "PNG", size: "420 KB", desc: "Page images, lossless" },
        { id: "jpg", format: "JPG", size: "180 KB", desc: "Page images, smaller" },
        { id: "txt", format: "Text", size: "12 KB", desc: "Selectable text only" },
      ]) as ExportOption[];
  $: selectedExport = exportOptions.find((o) => o.id === exportSelection) ?? exportOptions[0];

  onMount(() => {
    if (import.meta.env.DEV) {
      (
        window as {
          __EF_OPEN_BATCH?: (kind: BatchKind, paths: string[]) => void;
          __EF_PDF_SEARCH?: (query: string) => void;
        }
      ).__EF_OPEN_BATCH = (kind, paths) => openBatch(kind, paths);
      (
        window as {
          __EF_PDF_SEARCH?: (query: string) => void;
        }
      ).__EF_PDF_SEARCH = (query) => {
        pdfFindOpen = true;
        pdfFindQuery = query;
        void searchPdf(query);
      };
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
    if (doc?.path && doc.kind === "pdf") void initPdfRendering();

    const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemTheme = () => {
      if (localStorage.getItem("ef-theme")) return;
      theme = systemTheme.matches ? "dark" : "light";
      applyTheme();
    };
    systemTheme.addEventListener("change", onSystemTheme);

    const onStorage = (event: StorageEvent) => {
      if (event.key !== "ef-theme") return;
      if (event.newValue === "light" || event.newValue === "dark") {
        theme = event.newValue;
        applyTheme();
      }
    };
    window.addEventListener("storage", onStorage);

    let resizeTimer: number | undefined;
    const onResize = () => {
      if (!pdfDoc || !renderedPages[page]) return;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => void renderTextLayer(page), 120);
    };
    window.addEventListener("resize", onResize);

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
      return doc && doc.kind !== "pdf" && fileWorkspace ? fileWorkspace.save() : false;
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
        if (cancelled) {
          unlisten();
          unlistenRecents();
          unlistenDrop();
        } else {
          unlisteners.push(unlisten, unlistenRecents, unlistenDrop);
        }
      } catch {
        // Browser preview.
      }
    })();

    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
      systemTheme.removeEventListener("change", onSystemTheme);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("resize", onResize);
      window.clearTimeout(resizeTimer);
      activeTextLayer?.cancel();
      void pdfDoc?.loadingTask.destroy().catch(() => {});
    };
  });

  function applyTheme() {
    document.documentElement.dataset.theme = theme;
  }

  function toggleTheme() {
    theme = theme === "dark" ? "light" : "dark";
    localStorage.setItem("ef-theme", theme);
    applyTheme();
  }

  let templatesTitle = "Templates";

  /** An untitled document was saved: the window now shows that file. */
  function adoptUntitled(info: { path: string; name: string; size: number }) {
    if (!doc) return;
    doc = { ...doc, id: info.path, path: info.path, name: info.name, size: formatBytes(info.size), untitled: false };
    void updateTitle();
  }

  async function updateTitle() {
    // A document window is titled by its file name alone, like every Mac document app.
    const title = batchMode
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
        // Not a folder, or not readable; report it with the unsupported paths.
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

    const images = files.filter((path) => batchKindForPath(path) === "image");
    const media = files.filter((path) => batchKindForPath(path) === "media");
    if (!images.length && !media.length) {
      showToast("Drop one file to open it, or drop images or media to start a batch.");
      return;
    }
    if (images.length && media.length) {
      openBatch(null, files);
    } else {
      openBatch(images.length ? "images" : "media", files);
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
        { name: "Text", extensions: ["txt", "md", "json", "xml", "yaml", "yml", "html", "css", "js", "ts", "py", "rs", "sql", "sh"] },
        { name: "Media", extensions: ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma", "mp4", "mov", "webm", "avi", "mkv", "m4v", "wmv", "flv", "mpeg", "mpg"] },
        { name: "Archives", extensions: ["zip", "tar", "gz", "tgz", "7z", "rar"] },
        { name: "Fonts", extensions: ["ttf", "otf", "woff", "woff2"] },
        { name: "Documents", extensions: ["docx", "doc", "odt", "rtf", "epub", "pptx", "ppt", "odp"] },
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
        multiple: false,
        directory: false,
        filters,
      });
      if (typeof selected === "string") await openPath(selected);
    } catch {
      showToast("The file dialog could not open.");
    }
  }

  async function initPdfRendering() {
    if (!doc?.path || !("__TAURI_INTERNALS__" in window)) return;
    renderError = "";
    try {
      const pdfjs = await loadPdfJs();
      pdfjsLib = pdfjs;

      const { invoke } = await import("@tauri-apps/api/core");
      const data = await invoke<ArrayBuffer>("read_pdf_bytes", { path: doc.path });
      const loaded = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;

      pdfDoc = loaded;
      if (doc.pages !== loaded.numPages) {
        doc = { ...doc, pages: loaded.numPages };
      }

      await renderPage(page);
      void renderThumbnails();
    } catch (error) {
      renderError =
        error instanceof Error ? error.message : "This PDF could not be rendered.";
    }
  }

  async function renderTextLayer(pageNumber: number) {
    if (!pdfDoc || !pdfjsLib || !textLayerEl || !renderPageEl) return;
    const seq = ++textLayerSeq;
    activeTextLayer?.cancel();
    activeTextLayer = null;
    textLayerEl.replaceChildren();
    try {
      const pdfPage = await pdfDoc.getPage(pageNumber);
      if (seq !== textLayerSeq || !textLayerEl || !renderPageEl) return;
      const base = pdfPage.getViewport({ scale: 1 });
      const displayedWidth = renderPageEl.clientWidth || Math.round(520 * zoom);
      const scale = displayedWidth / base.width;
      const viewport = pdfPage.getViewport({ scale });
      const textLayer = await createPdfTextLayer(pdfjsLib, pdfPage, textLayerEl, viewport, {
        onLayer: (layer) => {
          activeTextLayer = layer;
          if (seq !== textLayerSeq) layer.cancel();
        },
      });
      activeTextLayer = textLayer;
      highlightPdfMatches();
    } catch {
      // Canceled or superseded by a newer page/zoom render.
    }
  }

  function clearPdfHighlights() {
    highlightPdfTextLayer(textLayerEl, "", -1);
  }

  function highlightPdfMatches() {
    if (!textLayerEl) return;
    const activeHit = pdfFindHits[pdfFindIndex];
    const pageHits = pdfFindHits.filter((hit) => hit.page === page);
    const activeOccurrenceOnPage = activeHit && activeHit.page === page
      ? pageHits.indexOf(activeHit)
      : -1;
    highlightPdfTextLayer(textLayerEl, pdfFindQuery, activeOccurrenceOnPage);
  }

  async function openPdfFind() {
    if (!doc?.path || doc.kind !== "pdf") return;
    pdfFindOpen = true;
    pdfPanelOpen = false;
    pdfTool = null;
    exportPanelOpen = false;
    await tick();
    pdfFindInput?.focus();
    pdfFindInput?.select();
  }

  function resetPdfFind() {
    pdfFindSeq += 1;
    clearTimeout(pdfFindTimer);
    pdfFindOpen = false;
    pdfFindQuery = "";
    pdfFindHits = [];
    pdfFindIndex = 0;
    pdfFindBusy = false;
    clearPdfHighlights();
  }

  function closePdfFind() {
    resetPdfFind();
  }

  function queuePdfFind() {
    clearTimeout(pdfFindTimer);
    pdfFindTimer = setTimeout(() => void searchPdf(pdfFindQuery), 220);
  }

  async function searchPdf(query: string) {
    const needle = query.trim().toLowerCase();
    const sequence = ++pdfFindSeq;
    pdfFindHits = [];
    pdfFindIndex = 0;
    if (!needle || !pdfDoc) {
      pdfFindBusy = false;
      clearPdfHighlights();
      return;
    }
    pdfFindBusy = true;
    let hits = [];
    try {
      hits = await searchPdfText(pdfDoc, needle, {
        maxHits: 500,
        shouldContinue: () => sequence === pdfFindSeq,
      });
    } catch {
      if (sequence === pdfFindSeq) {
        pdfFindBusy = false;
        pdfFindHits = [];
      }
      return;
    }
    if (sequence !== pdfFindSeq) return;
    pdfFindHits = hits;
    pdfFindBusy = false;
    if (hits.length) {
      await goToPdfHit(0);
    } else {
      clearPdfHighlights();
    }
  }

  async function goToPdfHit(index: number) {
    if (!pdfFindHits.length) return;
    const next = (index + pdfFindHits.length) % pdfFindHits.length;
    pdfFindIndex = next;
    const hit = pdfFindHits[next];
    page = hit.page;
    await renderPage(hit.page);
    highlightPdfMatches();
  }

  function nextPdfHit(delta: number) {
    if (!pdfFindHits.length) return;
    void goToPdfHit(pdfFindIndex + delta);
  }

  async function renderPage(pageNumber: number) {
    if (!pdfDoc) return;
    if (!renderedPages[pageNumber]) {
      try {
        const pdfPage = await pdfDoc.getPage(pageNumber);
        const nextRendered: Record<number, string> = {
          ...renderedPages,
          [pageNumber]: await renderPdfPageDataUrl(pdfPage, 760, "image/png"),
        };
        renderedPageOrder = [
          ...renderedPageOrder.filter((entry) => entry !== pageNumber),
          pageNumber,
        ];
        while (renderedPageOrder.length > 16) {
          const oldest = renderedPageOrder.shift();
          if (oldest !== undefined && oldest !== pageNumber) {
            delete nextRendered[oldest];
          }
        }
        renderedPages = nextRendered;
      } catch (error) {
        renderError =
          error instanceof Error ? error.message : "This page could not be rendered.";
        return;
      }
    }
    await tick();
    void renderTextLayer(pageNumber);
  }

  async function renderThumbnails() {
    if (!pdfDoc) return;
    const total = Math.min(pdfDoc.numPages, 24);
    for (let index = 1; index <= total; index += 1) {
      if (thumbnails[index]) continue;
      try {
        const pdfPage = await pdfDoc.getPage(index);
        thumbnails = {
          ...thumbnails,
          [index]: await renderPdfThumbnail(pdfPage, 160, 0.72),
        };
        await new Promise((resolve) => setTimeout(resolve, 0));
      } catch {
        return;
      }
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

  async function renderAllPagesForPrint(): Promise<string[]> {
    if (!pdfDoc) return [];
    const total = Math.min(pdfDoc.numPages, 100);
    const urls: string[] = [];
    for (let index = 1; index <= total; index += 1) {
      if (renderedPages[index]) {
        urls.push(renderedPages[index]);
        continue;
      }
      const pdfPage = await pdfDoc.getPage(index);
      urls.push(await renderPdfPageDataUrl(pdfPage, 1100, "image/png", undefined, 1));
    }
    return urls;
  }

  async function printCurrent() {
    if (!isPrintable) {
      showToast("Printing is available for PDF, image, table, text, document and Generator windows.");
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
    if (mode === "pdf" && doc?.kind === "pdf" && pdfDoc && pdfDoc.numPages > 1) {
      showToast(`Preparing ${Math.min(pdfDoc.numPages, 100)} pages for printing…`);
      try {
        printPages = await renderAllPagesForPrint();
      } catch {
        printPages = [];
      }
    }
    await tick();
    const clearPrintPages = () => {
      printPages = [];
      window.removeEventListener("afterprint", clearPrintPages);
    };
    window.addEventListener("afterprint", clearPrintPages);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("print_window");
    } catch {
      try {
        window.print();
      } catch {
        showToast("The system print dialog could not open.");
      }
    } finally {
      window.setTimeout(clearPrintPages, 5000);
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
      case "undo":
        if (isEditableFocus()) {
          document.execCommand("undo");
        } else if (mode === "media") {
          mediaWorkspace?.undo();
        } else if (mode === "pdf" && doc?.kind === "image") {
          fileWorkspace?.undo();
        } else {
          undo();
        }
        break;
      case "redo":
        if (isEditableFocus()) {
          document.execCommand("redo");
        } else if (mode === "media") {
          mediaWorkspace?.redo();
        } else if (mode === "pdf" && doc?.kind === "image") {
          fileWorkspace?.redo();
        } else {
          redo();
        }
        break;
      case "toggle-theme":
        toggleTheme();
        break;
      case "help":
        openHelp();
        break;
      case "shortcuts":
        openShortcuts();
        break;
    }
  }

  function nativeMenuItems(target?: Element) {
    if (target?.closest(".generator")) {
      return [
        { label: ACTIONS.export, icon: "save", action: () => void generatorRef?.savePrimary() },
        { separator: true },
        { label: "Open a file…", icon: "open", action: () => openFileDialog() },
      ];
    }
    if (target?.closest(".batchworkspace") || batchMode) {
      return [
        { label: "Back to Home", icon: "back", disabled: batchBusy, action: closeBatch },
        { label: "Open a file…", icon: "open", disabled: batchBusy, action: () => openFileDialog() },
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
        { label: "File info", icon: "info", action: () => openFilePanel("info") },
        { label: "Close window", icon: "close", action: () => void closeFile() },
      ];
    }
    const row = target?.closest(".file-row") as HTMLElement | null;
    if (row?.dataset.path) {
      const path = row.dataset.path;
      return [
        { label: "Open", icon: "open", action: () => void openPath(path) },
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
        { label: "File info", icon: "info", action: () => openFilePanel("info") },
        { label: "Close window", icon: "close", action: () => void closeFile() },
      ];
    }
    return [
      { label: "Open a file…", icon: "open", action: () => openFileDialog() },
      { label: ACTIONS.new, icon: "plus", action: openNew },
      { separator: true },
      { label: "Batch images", icon: "image", action: () => openBatch("images") },
      { label: "Batch media", icon: "waveform", action: () => openBatch("media") },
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
        else if (pdfFindOpen) closePdfFind();
        else if (pdfPanelOpen) pdfPanelOpen = false;
        else if (exportPanelOpen) exportPanelOpen = false;
        else if (pdfTool) pdfTool = null;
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
        if (doc.path) {
          if (event.key === "ArrowLeft" || event.key === "PageUp") {
            event.preventDefault();
            pdfWorkspace?.prevPage();
          } else if (event.key === "ArrowRight" || event.key === "PageDown") {
            event.preventDefault();
            pdfWorkspace?.nextPage();
          }
        } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
          if (page > 1) {
            event.preventDefault();
            selectPage(page - 1);
          }
        } else if (event.key === "ArrowRight" || event.key === "PageDown") {
          if (page < pageCount) {
            event.preventDefault();
            selectPage(page + 1);
          }
        }
      }
      return;
    }

    const key = event.key.toLowerCase();
    if (key === "f" && mode === "pdf" && doc?.kind === "pdf") {
      event.preventDefault();
      if (doc.path) void pdfWorkspace?.find();
      else void openPdfFind();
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
      } else if (mode === "pdf" && doc?.kind === "image") {
        if (event.shiftKey) fileWorkspace?.redo();
        else fileWorkspace?.undo();
      } else if (event.shiftKey) {
        redo();
      } else {
        undo();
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

  async function openDocument(id: string) {
    const target = docs.find((item) => item.id === id) ?? docs[0];
    if (!("__TAURI_INTERNALS__" in window)) {
      loadDocument(target);
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_document", { doc: target.id });
    } catch (error) {
      console.error("Could not open a document window", error);
      loadDocument(target);
    }
  }

  function loadDocument(target: Doc) {
    doc = target;
    mode = "pdf";
    tab = "pdf";
    page = 1;
    filePanelOpen = false;
    pdfPanelOpen = false;
    exportPanelOpen = false;
    pdfTool = null;
    resetPdfFind();
    combinePaths = [];
    splitMode = "each";
    splitRange = "1";
    rotateAngle = 90;
    rotateAllPages = false;
    fileSize = target.size;
    saved = "Sample";
    ops = [];
    redoOps = [];
    compressPresets = presetsFor(target);
    compressPreset = compressPresets[1].size;
    exportSelection = "pdf";
    quality = 72;
    updateTitle();
  }

  function goStart() {
    batchMode = false;
    batchKind = null;
    batchSeedPaths = [];
    batchBusy = false;
    mode = "start";
    doc = null;
    tab = "pdf";
    page = 1;
    filePanelOpen = false;
    pdfPanelOpen = false;
    exportPanelOpen = false;
    pdfTool = null;
    resetPdfFind();
    combinePaths = [];
    fileSize = "84 KB";
    saved = "Sample";
    ops = [];
    redoOps = [];
    compressPresets = presetsFor(null);
    compressPreset = compressPresets[1].size;
    exportSelection = "pdf";
    quality = 72;
    updateTitle();
  }

  function setTab(next: "pdf" | "media" | "view" | "help") {
    if (next === "help") {
      openHelp();
      return;
    }
    if (mode === "media") {
      filePanelOpen = false;
      if (next === "media") mediaWorkspace?.focusTrim();
      return;
    }
    if (mode !== "pdf") return;
    filePanelOpen = false;
    tab = next === "media" ? "pdf" : next;
  }

  function openFilePanel(initialTab: "open" | "recent" | "info" = "open") {
    fileTab = initialTab;
    filePanelOpen = true;
    pdfPanelOpen = false;
    exportPanelOpen = false;
    pdfTool = null;
  }

  function toggleFilePanel() {
    if (filePanelOpen) filePanelOpen = false;
    else openFilePanel("open");
  }

  function compress() {
    if (isRealDoc) {
      void compressReal();
      return;
    }
    const from = fileSize;
    const to = compressPreset;
    ops = [...ops, { type: "compress", from, to }];
    redoOps = [];
    fileSize = to;
    pdfPanelOpen = false;
    saved = "Sample updated";
    showToast(`Sample preview compressed to ${to}. Open a real PDF to write a compressed copy.`);
  }

  function openCompress() {
    pdfPanelOpen = true;
    exportPanelOpen = false;
    pdfTool = null;
  }

  async function compressReal() {
    if (!doc?.path) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const stem = doc.name.replace(/\.pdf$/i, "");
      const destination = await save({
        defaultPath: besideSource(doc.path, `${stem}-compressed.pdf`),
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (typeof destination !== "string") return;

      const { invoke } = await import("@tauri-apps/api/core");
      const [before, after] = await invoke<[number, number]>("compress_pdf", {
        source: doc.path,
        destination,
      });

      pdfPanelOpen = false;
      if (after < before) {
        ops = [
          ...ops,
          { type: "export", format: "Compressed PDF", size: formatBytes(after) },
        ];
        redoOps = [];
        saved = "Copy saved";
        showToast(
          `Compressed ${formatBytes(before)} to ${formatBytes(after)}. The original is untouched.`,
          writtenFileActions(destination, { onError: showToast }),
        );
      } else {
        showToast(
          `No reduction: ${formatBytes(before)} before, ${formatBytes(after)} after. The copy is on disk; the original is untouched.`,
          writtenFileActions(destination, { onError: showToast }),
        );
      }
    } catch (error) {
      showToast(
        typeof error === "string"
          ? error
          : "The compressed copy could not be written.",
      );
    }
  }

  function sign() {
    openPdfTool("sign");
  }

  function openPdfTool(tool: "combine" | "split" | "rotate" | "sign") {
    pdfTool = tool;
    pdfPanelOpen = false;
    exportPanelOpen = false;
  }

  function basename(path: string): string {
    return path.split(/[\\/]/).pop() ?? path;
  }

  async function chooseCombineFiles() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        multiple: true,
        directory: false,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      combinePaths = [...combinePaths, ...paths];
    } catch {
      showToast("The file dialog could not open.");
    }
  }

  function moveCombine(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= combinePaths.length) return;
    const next = [...combinePaths];
    [next[index], next[target]] = [next[target], next[index]];
    combinePaths = next;
  }

  function removeCombine(index: number) {
    combinePaths = combinePaths.filter((_, position) => position !== index);
  }

  async function combinePdfs() {
    if (combinePaths.length < 2) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(combinePaths[0], "Combined.pdf"),
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const [pages, bytes] = await invoke<[number, number]>("merge_pdfs", {
        sources: combinePaths,
        destination,
      });
      ops = [...ops, { type: "export", format: "Combined PDF", size: formatBytes(bytes) }];
      redoOps = [];
      pdfTool = null;
      saved = "Copy saved";
      showToast(
        `Combined ${pages} pages (${formatBytes(bytes)}). Every original is untouched.`,
        writtenFileActions(destination, { onError: showToast }),
      );
    } catch (error) {
      showToast(
        typeof error === "string" ? error : "The combined copy could not be written.",
      );
    }
  }

  function parsePageRange(input: string, maximum: number): number[] {
    const wanted = new Set<number>();
    for (const part of input.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(trimmed);
      if (!match) throw new Error(`"${trimmed}" is not a page or range.`);
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : start;
      if (start < 1 || end < start || end > maximum) {
        throw new Error(`Pages must be between 1 and ${maximum}.`);
      }
      for (let number = start; number <= end; number += 1) wanted.add(number);
    }
    if (!wanted.size) throw new Error("Choose at least one page.");
    return [...wanted];
  }

  async function splitPdf() {
    if (!doc?.path) {
      showToast("Sample preview only. Open a real PDF to split or extract pages.");
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const stem = doc.name.replace(/\.pdf$/i, "");
      if (splitMode === "each") {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const destination = await open({ directory: true, defaultPath: folderOf(doc.path) || undefined });
        if (typeof destination !== "string") return;
        const [files, bytes] = await invoke<[number, number]>("split_pdf", {
          source: doc.path,
          destination,
        });
        ops = [...ops, { type: "export", format: "Split PDFs", size: formatBytes(bytes) }];
        redoOps = [];
        pdfTool = null;
        saved = "Copy saved";
        showToast(
          `Wrote ${files} single-page PDFs (${formatBytes(bytes)}). The original is untouched.`,
          [{ label: revealLabel(document.documentElement.dataset.os ?? "macos"), run: () => void revealPath(destination, showToast) }],
        );
      } else {
        const pages = parsePageRange(splitRange, pageCount);
        const { save } = await import("@tauri-apps/plugin-dialog");
        const destination = await save({
          defaultPath: besideSource(doc.path, `${stem}-pages.pdf`),
          filters: [{ name: "PDF", extensions: ["pdf"] }],
        });
        if (typeof destination !== "string") return;
        const bytes = await invoke<number>("extract_pdf_pages", {
          source: doc.path,
          destination,
          pages,
        });
        ops = [...ops, { type: "export", format: "PDF pages", size: formatBytes(bytes) }];
        redoOps = [];
        pdfTool = null;
        saved = "Copy saved";
        showToast(
          `Wrote ${pages.length} ${pages.length === 1 ? "page" : "pages"} (${formatBytes(bytes)}). The original is untouched.`,
          writtenFileActions(destination, { onError: showToast }),
        );
      }
    } catch (error) {
      showToast(
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : "The split copy could not be written.",
      );
    }
  }

  async function rotatePdf() {
    if (!doc?.path) {
      showToast("Sample preview only. Open a real PDF to rotate pages.");
      return;
    }
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const stem = doc.name.replace(/\.pdf$/i, "");
      const destination = await save({
        defaultPath: besideSource(doc.path, `${stem}-rotated.pdf`),
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (typeof destination !== "string") return;
      const pages = rotateAllPages ? [] : [page];
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("rotate_pdf", {
        source: doc.path,
        destination,
        pages,
        degrees: Number(rotateAngle),
      });
      ops = [...ops, { type: "export", format: "Rotated PDF", size: formatBytes(bytes) }];
      redoOps = [];
      pdfTool = null;
      saved = "Copy saved";
      showToast(
        `Rotated ${rotateAllPages ? "every page" : `page ${page}`} by ${rotateAngle}° (${formatBytes(bytes)}). The original is untouched.`,
        writtenFileActions(destination, { onError: showToast }),
      );
    } catch (error) {
      showToast(
        typeof error === "string" ? error : "The rotated copy could not be written.",
      );
    }
  }

  function openExport() {
    if (mode === "media") {
      mediaWorkspace?.exportCopy();
      return;
    }
    exportPanelOpen = true;
    pdfPanelOpen = false;
    pdfTool = null;
  }

  async function renderPageExport(format: "png" | "jpg"): Promise<string | null> {
    if (!pdfDoc) return null;
    const pdfPage = await pdfDoc.getPage(page);
    return renderPdfPageDataUrl(
      pdfPage,
      1600,
      format === "png" ? "image/png" : "image/jpeg",
      0.92,
      1,
    );
  }

  async function extractPdfText(): Promise<string> {
    if (!pdfDoc) return "";
    const pages: string[] = [];
    for (let index = 1; index <= pdfDoc.numPages; index += 1) {
      const pdfPage = await pdfDoc.getPage(index);
      const content = await pdfPage.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ");
      pages.push(text);
    }
    return pages.join("\n\n");
  }

  function bytesToBase64(bytes: Uint8Array): string {
    let binary = "";
    const chunk = 0x8000;
    for (let index = 0; index < bytes.length; index += chunk) {
      binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
    }
    return btoa(binary);
  }

  async function exportReal(format: string) {
    if (!doc?.path) return;

    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const stem = doc.name.replace(/\.pdf$/i, "");
      const extension = format === "txt" ? "txt" : format;
      const filters =
        format === "pdf"
          ? [{ name: "PDF", extensions: ["pdf"] }]
          : format === "png"
            ? [{ name: "PNG", extensions: ["png"] }]
            : format === "jpg"
              ? [{ name: "JPG", extensions: ["jpg", "jpeg"] }]
              : [{ name: "Text", extensions: ["txt"] }];

      const destination = await save({
        defaultPath: besideSource(doc.path, `${stem}.${extension}`),
        filters,
      });
      if (typeof destination !== "string") return;

      const { invoke } = await import("@tauri-apps/api/core");
      let bytes = 0;
      let label = "";

      if (format === "pdf") {
        bytes = await invoke<number>("copy_pdf", {
          source: doc.path,
          destination,
        });
        label = "PDF";
      } else if (format === "png" || format === "jpg") {
        const dataUrl = await renderPageExport(format);
        if (!dataUrl) throw new Error("This page is still rendering. Try again in a moment.");
        const data = dataUrl.slice(dataUrl.indexOf(",") + 1);
        bytes = await invoke<number>("write_base64_file", {
          destination,
          data,
          source: doc.path,
        });
        label = format.toUpperCase();
      } else {
        const text = await extractPdfText();
        const data = bytesToBase64(new TextEncoder().encode(text));
        bytes = await invoke<number>("write_base64_file", {
          destination,
          data,
          source: doc.path,
        });
        label = "Text";
      }

      ops = [...ops, { type: "export", format: label, size: formatBytes(bytes) }];
      redoOps = [];
      exportPanelOpen = false;
      saved = "Copy saved";
      showToast(
        `Saved ${label} copy (${formatBytes(bytes)}). The original is untouched.`,
        writtenFileActions(destination, { onError: showToast }),
      );
    } catch (error) {
      showToast(
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : "The export could not be written.",
      );
    }
  }

  async function applyExport() {
    const opt = selectedExport;
    if (isRealDoc) {
      await exportReal(opt.id);
      return;
    }
    exportPanelOpen = false;
    showToast("Sample preview only. Open a real PDF to write an exported copy.");
  }

  function undo() {
    if (!ops.length) {
      showToast("Nothing to undo.");
      return;
    }
    const op = ops[ops.length - 1];
    ops = ops.slice(0, -1);
    redoOps = [...redoOps, op];
    if (op.type === "compress") fileSize = op.from;
    saved = isRealDoc ? "Opened just now" : "Sample";
    showToast("Last step undone.");
  }

  function redo() {
    if (!redoOps.length) {
      showToast("Nothing to redo.");
      return;
    }
    const op = redoOps[redoOps.length - 1];
    redoOps = redoOps.slice(0, -1);
    ops = [...ops, op];
    if (op.type === "compress") fileSize = op.to;
    saved = isRealDoc ? "Opened just now" : "Sample";
    showToast("Step reapplied.");
  }

  function historyLabel(op: Entry) {
    if (op.type === "open") return "Opened";
    if (op.type === "compress") return `Compressed ${op.from} to ${op.to}`;
    if (op.type === "sign") return "Sign (read-only)";
    if (op.type === "export") return `Exported ${op.format}`;
    return "";
  }

  function selectPage(n: number) {
    page = n;
    if (doc?.path) void renderPage(n);
  }

  async function refreshTextLayerAfterZoom() {
    if (!pdfDoc || !renderedPages[page]) return;
    await tick();
    void renderTextLayer(page);
  }

  function zoomIn() {
    if (doc?.kind === "pdf" && doc.path) {
      pdfWorkspace?.zoomIn();
      return;
    }
    zoom = Math.min(2, zoom + 0.25);
    void refreshTextLayerAfterZoom();
  }

  function zoomOut() {
    if (doc?.kind === "pdf" && doc.path) {
      pdfWorkspace?.zoomOut();
      return;
    }
    zoom = Math.max(0.5, zoom - 0.25);
    void refreshTextLayerAfterZoom();
  }

  function fitPage() {
    if (doc?.kind === "pdf" && doc.path) {
      pdfWorkspace?.fit();
      return;
    }
    zoom = 1;
    void refreshTextLayerAfterZoom();
  }

  function saveNow() {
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
    if (doc?.kind === "pdf" && doc.path) {
      // PDF tools write their results as new files, so the open PDF never has unsaved edits.
      showToast(`${doc.name} has no unsaved changes.`);
      return;
    }
    if (doc && doc.kind !== "pdf") {
      void fileWorkspace?.save();
      return;
    }
    showToast("Sample preview only. Open a real file to save it.");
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
    } else if (mode === "start") {
      showToast("Open a file first.");
    } else {
      showToast("Sample preview only. Open a real file to save a copy.");
    }
  }

  /** Export… (⇧⌘E): another format. */
  function exportNow() {
    if (generatorMode) void generatorRef?.savePrimary();
    else if (mode === "media") mediaWorkspace?.exportCopy();
    else if (mode === "pdf" && doc && doc.kind !== "pdf") void fileWorkspace?.exportFile();
    else if (mode === "pdf") openExport();
    else showToast("Open a file first.");
  }

  /** Revert to Original: drop the edits; Undo brings them back where the workspace allows. */
  function revertNow() {
    if (mode === "media") mediaWorkspace?.revert();
    else if (doc && doc.kind !== "pdf") void fileWorkspace?.revert();
    else if (doc?.kind === "pdf") showToast(`${doc.name} has no edits to revert.`);
    else showToast("Open a file first.");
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

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="app" oncontextmenu={handleNativeContextMenu}>
  <ShellBar
    mode={batchMode ? "batch" : generatorMode ? "generator" : mode}
    active={activeSection}
    fileName={batchMode ? "Batch" : generatorMode ? "Generator" : doc?.name ?? "Invoice-March.pdf"}
    fileKind={doc?.kind ?? "pdf"}
    fileIcon={iconForKind(doc?.kind ?? "pdf", doc?.ext ?? "pdf")}
    workspaceLabel={batchMode ? "Batch" : generatorMode ? "Generator" : doc ? kindLabel(doc.kind) : "PDF"}
    showHistory={!batchMode && doc?.kind === "media"}
    edited={$unsavedState}
    showView={doc?.kind === "pdf"}
    showTheme={!batchMode && !generatorMode && mode === "start"}
    canUndo={doc?.kind === "media" ? mediaCanUndo : ops.length > 0}
    canRedo={doc?.kind === "media" ? mediaCanRedo : redoOps.length > 0}
    saved={batchMode
      ? "Local only"
      : generatorMode
        ? "Live preview"
        : doc?.kind === "media"
          ? mediaStatus.saved
          : saved}
    {theme}
    onStart={batchMode ? closeBatch : generatorMode ? () => {} : goStart}
    onFile={batchMode ? openFileDialog : generatorMode ? openFileDialog : toggleFilePanel}
    onTab={setTab}
    onUndo={doc?.kind === "media" ? handleMediaUndo : undo}
    onRedo={doc?.kind === "media" ? handleMediaRedo : redo}
    onTheme={toggleTheme}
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
      <section class="start">
        <div class="start-inner">
          <h1>What do you want to do?</h1>
          <p class="lede">Open one file to work on it, or start a batch when you have many. Everything stays on this computer.</p>

          <div class="dropcard" onclick={() => openFileDialog()} role="button" tabindex="0" onkeydown={(e) => e.key === "Enter" && openFileDialog()}>
            <span class="dz-icon"><svg class="ico" viewBox="0 0 24 24"><use href="#i-open" /></svg></span>
            <span class="dztext">
              <b>Open a file</b>
              <span>Drop one file here, or drop several to start a batch. PDF, photo, video, audio, Word, Excel, CSV, ZIP.</span>
            </span>
            <button class="btn-primary" onclick={(e) => { e.stopPropagation(); openFileDialog(); }}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-open" /></svg>Open a file…
            </button>
          </div>

          <p class="formats-link">
            Works with PDF, JPG, MP4, MP3, DOCX, XLSX, CSV and ZIP.
            <button class="linkbtn" onclick={openFormats}>See all 57 file types</button>.
          </p>

          <div class="section">
            <div class="section-head">
              <h2>Batch</h2>
              <span class="section-note">Many files, one setting</span>
            </div>
            <div class="batch-tasks">
              <button class="task" onclick={() => openBatch("images")}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-image" /></svg>
                <span><b>Batch images</b><span>Resize or convert many photos and graphics</span></span>
              </button>
              <button class="task" onclick={() => openBatch("media")}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-waveform" /></svg>
                <span><b>Batch media</b><span>Compress, resize, rotate, speed or convert audio and video</span></span>
              </button>
            </div>
          </div>

          <div class="section">
            <div class="section-head">
              <h2>{recents.length ? "Recent files" : "Recent files"}</h2>
              <button class="linkbtn" onclick={() => openFilePanel("recent")}>All recent files</button>
            </div>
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
                  <p>No recent files yet. Open any file from this computer, drag one here, or explore a sample PDF below.</p>
                </div>
                <button class="file-row" onclick={() => openDocument("invoice-march")}>
                  <span class="file-ico pdf"><svg class="ico" viewBox="0 0 24 24"><use href="#i-file-pdf" /></svg></span>
                  <span class="file-main"><b>Invoice-March.pdf</b><span class="meta"><span>Sample PDF</span><span>84 KB</span><span>3 pages</span></span></span>
                  <span class="file-date">Sample</span>
                </button>
                <button class="file-row" onclick={() => openDocument("signed-contract")}>
                  <span class="file-ico pdf"><svg class="ico" viewBox="0 0 24 24"><use href="#i-file-pdf" /></svg></span>
                  <span class="file-main"><b>Signed-contract.pdf</b><span class="meta"><span>Sample PDF</span><span>46 KB</span><span>1 page</span></span></span>
                  <span class="file-date">Sample</span>
                </button>
              {/if}
            </div>
          </div>

          <div class="section">
            <div class="section-head"><h2>Common tasks</h2></div>
            <div class="tasks">
              <button class="task" onclick={() => openFileDialog("pdf")}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-combine" /></svg>
                <span><b>Open or combine PDFs</b><span>Render, select text, compress, split, combine or rotate</span></span>
              </button>
              <button class="task" onclick={() => openFileDialog("images")}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-image" /></svg>
                <span><b>Resize or compress a photo</b><span>Open an image in Canvas for resize, crop, convert or compress</span></span>
              </button>
              <button class="task" onclick={openNew}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-plus" /></svg>
                <span><b>{ACTIONS.new}</b><span>A text document, spreadsheet, PDF document, invoice, résumé and more</span></span>
              </button>
              <button class="task" onclick={() => openFileDialog("media")}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-waveform" /></svg>
                <span><b>Trim or compress media</b><span>Open audio or video for timeline trim, crop, resize or speed</span></span>
              </button>
            </div>
          </div>
        </div>
      </section>
    {:else if doc && doc.kind === "pdf" && doc.path && pdfHost}
      <PdfWorkspace
        bind:this={pdfWorkspace}
        doc={{ id: doc.path, name: doc.name, ext: doc.ext, size: doc.size, pages: doc.pages }}
        host={pdfHost}
        showFooter={false}
      />
    {:else if doc && doc.kind === "media" && doc.path && mediaHost}
      <MediaWorkspace
        bind:this={mediaWorkspace}
        doc={{ id: doc.path, name: doc.name, ext: doc.ext, size: doc.size, detail: doc.detail }}
        host={mediaHost}
        onNotify={showToast}
        onStatus={handleMediaStatus}
        onHistoryState={handleMediaHistory}
      />
    {:else if doc && doc.kind !== "pdf" && doc.path}
      <FileWorkspace bind:this={fileWorkspace} doc={{ ...doc, path: doc.path }} onNotify={showToast} onAdopt={adoptUntitled} />
    {:else}
      <section class="workspace">
        <aside class="rail" aria-label="Pages and tools">
          <p class="rail-title">Pages</p>
          {#each Array.from({ length: pageCount }, (_, i) => i + 1) as n}
            <button
              class="thumb"
              class:selected={page === n}
              class:has-image={!!thumbnails[n]}
              onclick={() => selectPage(n)}
              aria-label={`Page ${n}`}
            >
              {#if thumbnails[n]}
                <img class="thumb-img" src={thumbnails[n]} alt="" />
              {:else}
                <span class="tl w70"></span><span class="tl w45"></span>
                <span class="tb"></span>
                <span class="tl"></span><span class="tl w70"></span><span class="tl w45"></span>
              {/if}
              <span class="tn">{n}</span>
            </button>
          {/each}

          <p class="rail-title tools">Tools</p>
          {#if tab === "pdf"}
            <button class="rail-tool" class:active={pdfTool === "combine"} onclick={() => openPdfTool("combine")}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-combine" /></svg>Combine
            </button>
            <button class="rail-tool" class:active={pdfTool === "split"} onclick={() => openPdfTool("split")}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-split" /></svg>Split
            </button>
            <button class="rail-tool" class:active={pdfPanelOpen} onclick={openCompress}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-compress" /></svg>Compress
            </button>
            <button class="rail-tool" class:active={pdfTool === "rotate"} onclick={() => openPdfTool("rotate")}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-rotate" /></svg>Rotate
            </button>
            <button class="rail-tool" class:active={pdfTool === "sign"} onclick={sign}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-sign" /></svg>Sign
            </button>
            <button class="rail-tool" onclick={printCurrent}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-print" /></svg>Print
            </button>
            <button class="rail-tool" class:active={pdfFindOpen} onclick={openPdfFind}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-search" /></svg>Find
            </button>
            <button class="rail-tool" class:active={exportPanelOpen} onclick={openExport}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-export" /></svg>Export
            </button>
          {:else if tab === "view"}
            <button class="rail-tool" onclick={zoomIn}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-zoom" /></svg>Zoom in
            </button>
            <button class="rail-tool" onclick={zoomOut}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-zoom" /></svg>Zoom out
            </button>
            <button class="rail-tool" onclick={fitPage}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-fit" /></svg>Fit page
            </button>
          {:else}
            <button class="rail-tool" onclick={openHelp}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-help" /></svg>Help topics
            </button>
            <button class="rail-tool" onclick={openShortcuts}>
              <svg class="ico" viewBox="0 0 24 24"><use href="#i-info" /></svg>Shortcuts
            </button>
          {/if}
        </aside>

        <div class="canvas">
          <div class="docview" style={`--doc-scale:${zoom}`}>
            <div class="docbar" aria-label="Document history">
              <span class="docbar-label">History</span>
              <ol class="history" aria-live="polite">
                {#each history as op, i}
                  <li class:current={i === history.length - 1}>{historyLabel(op)}</li>
                {/each}
              </ol>
              {#if isRealDoc && doc?.kind === "pdf"}
                <div class="pdf-find">
                  {#if pdfFindOpen}
                    <input
                      bind:this={pdfFindInput}
                      bind:value={pdfFindQuery}
                      oninput={queuePdfFind}
                      onkeydown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          nextPdfHit(event.shiftKey ? -1 : 1);
                        }
                      }}
                      placeholder="Find in document"
                      aria-label="Find in document"
                      spellcheck="false"
                    />
                    <span class="pdf-find-count">
                      {pdfFindBusy
                        ? "Searching…"
                        : pdfFindQuery.trim()
                          ? pdfFindHits.length
                            ? `${pdfFindIndex + 1} of ${pdfFindHits.length}`
                            : "No matches"
                          : ""}
                    </span>
                    <button type="button" class="iconbtn" onclick={() => nextPdfHit(-1)} disabled={!pdfFindHits.length} aria-label="Previous match">
                      <svg class="ico" viewBox="0 0 24 24"><use href="#i-chevron" /></svg>
                    </button>
                    <button type="button" class="iconbtn" onclick={() => nextPdfHit(1)} disabled={!pdfFindHits.length} aria-label="Next match">
                      <svg class="ico" viewBox="0 0 24 24"><use href="#i-chevron" /></svg>
                    </button>
                    <button type="button" class="iconbtn" onclick={closePdfFind} aria-label="Close find">
                      <svg class="ico" viewBox="0 0 24 24"><use href="#i-close" /></svg>
                    </button>
                  {:else}
                    <button type="button" class="linkbtn pdf-find-open" onclick={openPdfFind}>
                      <svg class="ico" viewBox="0 0 24 24"><use href="#i-search" /></svg>Find
                    </button>
                  {/if}
                </div>
              {/if}
            </div>

            {#if doc?.kind === "pdf"}
              {#if renderError}
                <article class="page realdoc">
                  <div class="realdoc-head">
                    <span>PDF opened</span>
                    <span>{fileSize} · {pageCount} {pageCount === 1 ? "page" : "pages"}</span>
                  </div>
                  <div class="realdoc-rule"></div>
                  <svg class="realdoc-glyph" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-file-pdf" /></svg>
                  <h1>Could not render this page</h1>
                  <p class="realdoc-note">{renderError}</p>
                  <p class="realdoc-note">The file is still open. The original is untouched.</p>
                </article>
              {:else if renderedPages[page]}
                <article class="page renderpage" class:print-replaced={printPages.length > 0} bind:this={renderPageEl}>
                  <img src={renderedPages[page]} alt={`Page ${page} of ${doc.name}`} draggable="false" />
                  <div class="textLayer" bind:this={textLayerEl} aria-label={`Selectable text on page ${page}`}></div>
                </article>
                {#if printPages.length > 0}
                  <div class="pdf-print-pages" aria-hidden="true">
                    {#each printPages as src, index}
                      <article class="page pdf-print-page">
                        <img {src} alt={`Page ${index + 1} of ${doc.name}`} />
                      </article>
                    {/each}
                  </div>
                {/if}
              {:else}
                <article class="page realdoc">
                  <div class="realdoc-head">
                    <span>PDF opened</span>
                    <span>{fileSize} · {pageCount} {pageCount === 1 ? "page" : "pages"}</span>
                  </div>
                  <div class="realdoc-rule"></div>
                  <svg class="realdoc-glyph" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-file-pdf" /></svg>
                  <h1>{doc.name}</h1>
                  <p class="inv-sub">Rendering page {page} of {pageCount}…</p>
                  <p class="realdoc-note">Reading the page from this computer. Nothing is uploaded.</p>
                  <dl class="realdoc-facts">
                    <div><dt>File</dt><dd>{doc.name}</dd></div>
                    <div><dt>Size</dt><dd>{fileSize}</dd></div>
                    <div><dt>Pages</dt><dd>{pageCount}</dd></div>
                    <div><dt>Source</dt><dd>Local file. The original is untouched.</dd></div>
                  </dl>
                </article>
              {/if}
            {:else if doc?.id === "signed-contract"}
              <article class="page contract">
                <div class="inv-top">
                  <div class="inv-brand">NORTHWIND<span>STUDIO</span></div>
                  <div class="inv-meta">AGREEMENT<b>#1042-A</b>March 8, 2026</div>
                </div>
                <div class="inv-rule"></div>
                <h1>Services agreement</h1>
                <p class="inv-sub">Brand identity design for Acme Corporation</p>
                <h2>Scope</h2>
                <p>Northwind Studio will deliver the logo system, colour palette, type choices and brand guidelines described in project 24-118.</p>
                <h2>Payment</h2>
                <p>The project fee is $4,280.00, due within 30 days of the invoice date. Expenses are billed at cost with receipts.</p>
                <h2>Ownership</h2>
                <p>The final files transfer to Acme Corporation when the invoice is paid in full. Northwind Studio may show the work in its portfolio.</p>
                <h2>Term</h2>
                <p>This agreement starts on March 8, 2026 and continues until both parties confirm the work is complete.</p>
                <div class="contract-sign">
                  <div>
                    <span>For Northwind Studio</span>
                    <b>A. Morgan</b>
                    <small>March 8, 2026</small>
                  </div>
                  <div>
                    <span>For Acme Corporation</span>
                    <b></b>
                    <small>Read-only sample</small>
                  </div>
                </div>
                <div class="inv-foot">Signed copies stay on this computer. Nothing is uploaded.</div>
              </article>
            {:else if page === 1}
              <article class="page">
                <div class="inv-top">
                  <div class="inv-brand">NORTHWIND<span>STUDIO</span></div>
                  <div class="inv-meta">INVOICE<b>#1042</b>March 14, 2026</div>
                </div>
                <div class="inv-rule"></div>
                <h1>Invoice</h1>
                <p class="inv-sub">For brand identity and design services</p>
                <div class="inv-bill">
                  <div><span>Billed to</span><b>Acme Corporation</b>1200 Market Street<br />San Francisco, CA 94102</div>
                  <div><span>Project</span><b>Brand identity</b>Project 24-118<br />Due April 14, 2026</div>
                </div>
                <table class="inv-table">
                  <thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
                  <tbody>
                    <tr><td>Discovery workshop</td><td class="num">2</td><td class="num">$450.00</td><td class="num">$900.00</td></tr>
                    <tr><td>Logo system</td><td class="num">1</td><td class="num">$1,800.00</td><td class="num">$1,800.00</td></tr>
                    <tr><td>Brand guidelines</td><td class="num">1</td><td class="num">$1,200.00</td><td class="num">$1,200.00</td></tr>
                    <tr><td>Stationery design</td><td class="num">1</td><td class="num">$380.00</td><td class="num">$380.00</td></tr>
                  </tbody>
                </table>
                <div class="inv-total"><span>Total due</span><b>$4,280.00</b></div>
                <div class="inv-foot">Thank you for your business. Payment by bank transfer within 30 days.</div>
              </article>
            {:else if page === 2}
              <article class="page">
                <div class="inv-top">
                  <div class="inv-brand">NORTHWIND<span>STUDIO</span></div>
                  <div class="inv-meta">INVOICE<b>#1042</b>Page 2 of 3</div>
                </div>
                <div class="inv-rule"></div>
                <h1>Expenses</h1>
                <p class="inv-sub">Reimbursable costs included with this invoice</p>
                <table class="inv-table">
                  <thead><tr><th>Date</th><th>Description</th><th class="num">Amount</th></tr></thead>
                  <tbody>
                    <tr><td>Mar 3</td><td>Client workshop, room hire</td><td class="num">$180.00</td></tr>
                    <tr><td>Mar 5</td><td>Print proofs and courier</td><td class="num">$64.00</td></tr>
                    <tr><td>Mar 9</td><td>Stock photography licence</td><td class="num">$240.00</td></tr>
                    <tr><td>Mar 11</td><td>Travel, client presentation</td><td class="num">$96.00</td></tr>
                  </tbody>
                </table>
                <div class="inv-total"><span>Expenses total</span><b>$580.00</b></div>
                <p class="inv-foot">Receipts are attached to the project folder. Mileage is billed at the standard rate.</p>
              </article>
            {:else}
              <article class="page">
                <div class="inv-top">
                  <div class="inv-brand">NORTHWIND<span>STUDIO</span></div>
                  <div class="inv-meta">INVOICE<b>#1042</b>Page 3 of 3</div>
                </div>
                <div class="inv-rule"></div>
                <h1>Terms</h1>
                <p class="inv-sub">A short summary of how this project is billed</p>
                <h2>Payment</h2>
                <p>Payment is due within 30 days of the invoice date. Please include the invoice number with your transfer.</p>
                <h2>What is included</h2>
                <ul>
                  <li>Discovery workshop and written summary</li>
                  <li>Logo system, colour palette and type choices</li>
                  <li>Brand guidelines in PDF and print-ready formats</li>
                </ul>
                <h2>Changes</h2>
                <p>Work outside the agreed scope is quoted before it starts. The original files remain the property of Northwind Studio until the invoice is paid in full.</p>
                <p class="inv-foot">Questions? Reply to this invoice or call the studio on the number above.</p>
              </article>
            {/if}
          </div>
        </div>

        {#if pdfPanelOpen}
          <aside class="sidepanel">
            <div class="panel-head">
              <h2>{isRealDoc ? "Compress a copy" : "Compress PDF"}</h2>
              <button class="panel-close" onclick={() => (pdfPanelOpen = false)} aria-label="Close panel">
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-close" /></svg>
              </button>
            </div>
            <div class="panel-body">
              {#if isRealDoc}
                <p class="note">Re-saves the PDF with lopdf stream compression. Embedded images are not downsampled, so image-heavy PDFs may not shrink.</p>
                <button class="btn-primary btn-block" onclick={compressReal}>
                  <svg class="ico" viewBox="0 0 24 24"><use href="#i-compress" /></svg>Compress a copy
                </button>
                <p class="note">You choose where to write the copy. The original is never overwritten, and actual before and after bytes are reported.</p>
              {:else}
                <h3>Choose a size</h3>
                {#each compressPresets as preset}
                  <button class="preset" class:selected={compressPreset === preset.size} onclick={() => (compressPreset = preset.size)}>
                    <span class="radio"></span>
                    <span><b>{preset.title}</b><span>{preset.desc}, {preset.size}</span></span>
                  </button>
                {/each}
                <div class="estimate">
                  <span>Before <b>{fileSize}</b></span>
                  <span>After <b>{compressPreset}</b></span>
                </div>
                <h3>Quality</h3>
                <div class="slider-row">
                  <input type="range" min="30" max="100" bind:value={quality} aria-label="PDF quality" />
                  <span class="slider-val">{quality}%</span>
                </div>
                <button class="btn-primary btn-block" onclick={compress}>
                  <svg class="ico" viewBox="0 0 24 24"><use href="#i-compress" /></svg>Compress
                </button>
                <p class="note">The original PDF stays untouched. Compression applies to the working copy.</p>
              {/if}
            </div>
          </aside>
        {/if}

        {#if pdfTool}
          <aside class="sidepanel">
            <div class="panel-head">
              <h2>{pdfTool === "combine" ? "Combine PDFs" : pdfTool === "split" ? "Split PDF" : pdfTool === "rotate" ? "Rotate pages" : "Digital signatures"}</h2>
              <button class="panel-close" onclick={() => (pdfTool = null)} aria-label="Close panel">
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-close" /></svg>
              </button>
            </div>
            <div class="panel-body">
              {#if pdfTool === "sign"}
                <h3>Read-only boundary</h3>
                <p class="note">Cryptographic PDF signing is not implemented in this release.</p>
                <p class="note">A drawn image on top of a page is not a cryptographic signature. Real PDF signing requires a user certificate flow and a PDF signing engine, so EditFiles does not fake a signed PDF.</p>
                <p class="note">The original PDF stays untouched.</p>
              {:else if pdfTool === "combine"}
                <p class="note">Add two or more PDFs. They are combined in the order listed, top to bottom. Writes a new file; every original stays untouched.</p>
                <button class="addfiles" onclick={chooseCombineFiles}>Choose PDFs…</button>
                {#if combinePaths.length}
                  <ul class="combine-list">
                    {#each combinePaths as path, index}
                      <li class="ordrow">
                        <span class="num">{index + 1}</span>
                        <span class="combine-name">{basename(path)}</span>
                        <span class="moves">
                          <button onclick={() => moveCombine(index, -1)} disabled={index === 0} aria-label="Move up">↑</button>
                          <button onclick={() => moveCombine(index, 1)} disabled={index === combinePaths.length - 1} aria-label="Move down">↓</button>
                          <button onclick={() => removeCombine(index)} aria-label="Remove">×</button>
                        </span>
                      </li>
                    {/each}
                  </ul>
                {/if}
                <div class="estimate">
                  <span><b>{combinePaths.length}</b> PDFs</span>
                  <span>{combinePaths.length < 2 ? "Add one more" : "Ready"}</span>
                </div>
                <button class="btn-primary btn-block" onclick={combinePdfs} disabled={combinePaths.length < 2}>
                  <svg class="ico" viewBox="0 0 24 24"><use href="#i-combine" /></svg>Combine a copy
                </button>
              {:else if pdfTool === "split"}
                <h3>How to split</h3>
                <button class="preset" class:selected={splitMode === "each"} onclick={() => (splitMode = "each")}>
                  <span class="radio"></span>
                  <span><b>Every page</b><span>One PDF per page, written to a folder</span></span>
                </button>
                <button class="preset" class:selected={splitMode === "range"} onclick={() => (splitMode = "range")}>
                  <span class="radio"></span>
                  <span><b>Selected pages</b><span>One PDF with the pages you choose</span></span>
                </button>
                {#if splitMode === "range"}
                  <div class="field">
                    <label for="split-range">Pages</label>
                    <input id="split-range" bind:value={splitRange} placeholder="1-3, 5" />
                  </div>
                {/if}
                <div class="estimate">
                  <span>Source <b>{pageCount} {pageCount === 1 ? "page" : "pages"}</b></span>
                  <span>{splitMode === "each" ? "Folder" : "One PDF"}</span>
                </div>
                <button class="btn-primary btn-block" onclick={splitPdf}>
                  <svg class="ico" viewBox="0 0 24 24"><use href="#i-split" /></svg>Split a copy
                </button>
                <p class="note">Writes new files where you choose. The original PDF stays untouched.</p>
              {:else}
                <h3>Angle</h3>
                {#each [90, 180, 270] as angle}
                  <button class="preset" class:selected={rotateAngle === angle} onclick={() => (rotateAngle = angle)}>
                    <span class="radio"></span>
                    <span><b>{angle}°</b><span>{angle === 180 ? "Upside down" : "Clockwise"}</span></span>
                  </button>
                {/each}
                <label class="checkline">
                  <input type="checkbox" bind:checked={rotateAllPages} />
                  All pages (otherwise page {page})
                </label>
                <div class="estimate">
                  <span><b>{rotateAllPages ? pageCount : 1}</b> {rotateAllPages && pageCount !== 1 ? "pages" : "page"}</span>
                  <span>{rotateAngle}° clockwise</span>
                </div>
                <button class="btn-primary btn-block" onclick={rotatePdf}>
                  <svg class="ico" viewBox="0 0 24 24"><use href="#i-rotate" /></svg>Rotate a copy
                </button>
                <p class="note">Writes a new file. The original PDF stays untouched.</p>
              {/if}
            </div>
          </aside>
        {/if}

        {#if exportPanelOpen}
          <aside class="sidepanel">
            <div class="panel-head">
              <h2>Export</h2>
              <button class="panel-close" onclick={() => (exportPanelOpen = false)} aria-label="Close panel">
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-close" /></svg>
              </button>
            </div>
            <div class="panel-body">
              <h3>Format</h3>
              {#each exportOptions as opt}
                <button class="preset" class:selected={exportSelection === opt.id} onclick={() => (exportSelection = opt.id)}>
                  <span class="radio"></span>
                  <span><b>{opt.format}</b><span>{opt.desc}</span></span>
                </button>
              {/each}
              <div class="estimate">
                <span>Output <b>{selectedExport.size}</b></span>
                <span>{selectedExport.format}</span>
              </div>
              <button class="btn-primary btn-block" onclick={applyExport}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-export" /></svg>Save a copy
              </button>
              <p class="note">{isRealDoc ? "Writes a new file where you choose. The original stays untouched." : "Writes a new file to Downloads. The working file stays here."}</p>
            </div>
          </aside>
        {/if}
      </section>
    {/if}
  </main>

  <footer class="footer">
    {#if doc?.kind === "media" && mode === "media"}
      <span class="fcell"><b>Media</b></span>
      <span class="fcell">{mediaStatus.duration} · {mediaStatus.size}</span>
      <span class="fcell">Selection {mediaStatus.selection}</span>
      <span class="right">
        <span class="fcell">{mediaStatus.mode}</span>
        <span class="fcell">Local only</span>
        <span class="fcell">{mediaStatus.zoom}%</span>
      </span>
    {:else}
      <span class="fcell">{generatorMode ? "Generator" : doc?.kind === "pdf" ? `Page ${page} of ${pageCount}` : doc ? kindLabel(doc.kind) : "Ready"}</span>
      {#if mode === "pdf"}<span class="fcell">{fileSize}</span>{/if}
      <span class="right">
        <span class="fcell">Local only</span>
        {#if !generatorMode}<span class="fcell">{Math.round(zoom * 100)}%</span>{/if}
      </span>
    {/if}
  </footer>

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
          <button class="fnav" onclick={() => { filePanelOpen = false; saveCopyNow(); }}><svg class="ico" viewBox="0 0 24 24"><use href="#i-save" /></svg>{ACTIONS.saveCopy}</button>
          <button class="fnav" onclick={() => { filePanelOpen = false; exportNow(); }}><svg class="ico" viewBox="0 0 24 24"><use href="#i-export" /></svg>{ACTIONS.export}</button>
          <button class="fnav" onclick={() => { filePanelOpen = false; revertNow(); }}><svg class="ico" viewBox="0 0 24 24"><use href="#i-undo" /></svg>{ACTIONS.revert}</button>
          <button class="fnav" onclick={printCurrent}><svg class="ico" viewBox="0 0 24 24"><use href="#i-print" /></svg>{ACTIONS.print}</button>
          <button class="fnav" class:active={fileTab === "info"} onclick={() => (fileTab = "info")}><svg class="ico" viewBox="0 0 24 24"><use href="#i-info" /></svg>Info</button>
          {#if mode === "pdf" || mode === "media"}
            <button class="fnav" onclick={closeFile}><svg class="ico" viewBox="0 0 24 24"><use href="#i-close" /></svg>Close window</button>
          {/if}
        </nav>
        <div class="fpanel-bottom">Local only. Originals stay untouched.</div>
      </aside>
      <section class="fpanel-content">
        <div class="fpanel">
          {#if fileTab === "open"}
            <h1>Open</h1>
            <p class="sub">Open a file from this computer, create a document, or inspect a sample PDF.</p>
            <div class="fp-tiles">
              <button class="fp-tile" onclick={() => openFileDialog()}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-folder" /></svg>
                <span><b>This computer</b><span>Browse any of the 57 supported file types</span></span>
              </button>
              <button class="fp-tile" onclick={() => { filePanelOpen = false; openNew(); }}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-plus" /></svg>
                <span><b>{ACTIONS.new}</b><span>A text document, spreadsheet, PDF document, invoice, résumé and more</span></span>
              </button>
              <button class="fp-tile" onclick={() => openDocument("invoice-march")}>
                <svg class="ico" viewBox="0 0 24 24"><use href="#i-sample" /></svg>
                <span><b>Sample PDF</b><span>Open the built-in 3-page invoice sample</span></span>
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
                <dt>Location</dt><dd>{doc.path ?? "Built-in sample"}</dd>
              {/if}
              <dt>Version</dt><dd>EditFiles 1.0.0</dd>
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

  {#if newOpen}
    <NewChooser onCreate={createNew} onClose={() => (newOpen = false)} />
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
