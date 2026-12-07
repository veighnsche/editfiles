<script lang="ts">
  import { onMount } from "svelte";
  import type { DeskWin, Doc } from "./types";
  import PdfWorkspace from "../workspaces/pdf/PdfWorkspace.svelte";
  import { createWebPdfHost } from "../platform/web/pdfHost";
  import { onDocCommand, provideHistory } from "./commands";

  export let win: DeskWin;
  export let doc: Doc;

  let workspace:
    | {
        zoomIn: () => void;
        zoomOut: () => void;
        fit: () => void;
        fitWidth: () => void;
        actualSize: () => void;
        showPages: () => Promise<void>;
        undo: () => void;
        redo: () => void;
        historyLabels: () => { undo: string | null; redo: string | null };
        find: () => Promise<void>;
        print: () => Promise<void>;
        saveCopy: () => Promise<void>;
        exportMenu: (x: number, y: number) => void;
        runTool: (id: string) => void;
        save: () => Promise<boolean>;
        revert: () => Promise<void>;
        currentBytes: () => Uint8Array | null;
        isEdited: () => boolean;
      }
    | undefined;

  $: pdfDoc = {
    id: doc.id,
    name: doc.name,
    ext: doc.ext,
    size: doc.size,
    pages: doc.pages,
  };
  // One host per file, kept when a refreshed `doc` object arrives (it holds the original).
  let host: ReturnType<typeof createWebPdfHost>;
  let hostDocId = "";
  $: if (doc.id !== hostDocId) {
    hostDocId = doc.id;
    host = createWebPdfHost(win, doc);
  }

  function downloadPdf(bytes: Uint8Array) {
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/pdf" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = doc.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  onMount(() => {
    const onView = (event: Event) => {
      const detail = (event as CustomEvent<{ winId: string; action: string }>).detail;
      if (detail?.winId !== win.id) return;
      if (detail.action === "fit") workspace?.fit();
      else if (detail.action === "fit-width") workspace?.fitWidth();
      else if (detail.action === "actual") workspace?.actualSize();
      else if (detail.action === "in") workspace?.zoomIn();
      else if (detail.action === "out") workspace?.zoomOut();
      else if (detail.action === "pages") void workspace?.showPages();
    };
    window.addEventListener("desk:view", onView);
    // File, Edit and Tools menu commands from this window.
    const offCommand = onDocCommand(() => doc.id, (command) => {
      if (!workspace) return false;
      if (command === "save") void workspace.save();
      else if (command === "revert") void workspace.revert();
      else if (command === "download") {
        const bytes = workspace.currentBytes();
        if (!bytes) return false;
        downloadPdf(bytes);
      } else if (command === "find") void workspace.find();
      else if (command === "print") void workspace.print();
      else if (command === "saveCopy") void workspace.saveCopy();
      else if (command === "export") {
        const rect = document.querySelector(`[data-win-id="${win.id}"]`)?.getBoundingClientRect();
        workspace.exportMenu((rect?.left ?? 0) + 24, (rect?.top ?? 0) + 44);
      } else if (command.startsWith("tool:")) workspace.runTool(command.slice(5));
      // Edit > Undo / Redo for page edits (docs/VISUAL_AUDIT.md 2.6).
      else if (command === "undo") workspace.undo();
      else if (command === "redo") workspace.redo();
      else return false;
    });
    const offHistory = provideHistory(doc.id, () => workspace?.historyLabels() ?? { undo: null, redo: null });
    return () => {
      window.removeEventListener("desk:view", onView);
      offCommand();
      offHistory();
    };
  });
</script>

<PdfWorkspace bind:this={workspace} doc={pdfDoc} {host} />
