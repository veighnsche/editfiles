<script lang="ts">
  import { onMount } from "svelte";
  import type { DeskWin, Doc } from "./types";
  import PdfWorkspace from "../workspaces/pdf/PdfWorkspace.svelte";
  import { createWebPdfHost } from "../platform/web/pdfHost";
  import { onDocCommand } from "./commands";

  export let win: DeskWin;
  export let doc: Doc;

  let workspace:
    | {
        zoomIn: () => void;
        zoomOut: () => void;
        fit: () => void;
        find: () => Promise<void>;
        print: () => Promise<void>;
        saveCopy: () => Promise<void>;
        exportMenu: (x: number, y: number) => void;
        runTool: (id: string) => void;
      }
    | undefined;

  $: pdfDoc = {
    id: doc.id,
    name: doc.name,
    ext: doc.ext,
    size: doc.size,
    pages: doc.pages,
  };
  $: host = createWebPdfHost(win, doc);

  onMount(() => {
    const onView = (event: Event) => {
      const detail = (event as CustomEvent<{ winId: string; action: string }>).detail;
      if (detail?.winId !== win.id) return;
      if (detail.action === "fit") workspace?.fit();
      else if (detail.action === "in") workspace?.zoomIn();
      else if (detail.action === "out") workspace?.zoomOut();
    };
    window.addEventListener("desk:view", onView);
    // File, Edit and Tools menu commands from this window.
    const offCommand = onDocCommand(() => doc.id, (command) => {
      if (!workspace) return false;
      if (command === "find") void workspace.find();
      else if (command === "print") void workspace.print();
      else if (command === "saveCopy") void workspace.saveCopy();
      else if (command === "export") {
        const rect = document.querySelector(`[data-win-id="${win.id}"]`)?.getBoundingClientRect();
        workspace.exportMenu((rect?.left ?? 0) + 24, (rect?.top ?? 0) + 44);
      } else if (command.startsWith("tool:")) workspace.runTool(command.slice(5));
      else return false;
    });
    return () => {
      window.removeEventListener("desk:view", onView);
      offCommand();
    };
  });
</script>

<PdfWorkspace bind:this={workspace} doc={pdfDoc} {host} />
