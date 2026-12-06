<script lang="ts">
  import { onMount } from "svelte";
  import type { DeskWin, Doc } from "./types";
  import PdfWorkspace from "../workspaces/pdf/PdfWorkspace.svelte";
  import { createWebPdfHost } from "../platform/web/pdfHost";

  export let win: DeskWin;
  export let doc: Doc;

  let workspace:
    | { zoomIn: () => void; zoomOut: () => void; fit: () => void }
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
    return () => window.removeEventListener("desk:view", onView);
  });
</script>

<PdfWorkspace bind:this={workspace} doc={pdfDoc} {host} />
