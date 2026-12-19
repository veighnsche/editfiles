<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import DocumentWorkspace from "../workspaces/document/DocumentWorkspace.svelte";
  import { createWebDocumentHost } from "../platform/web/documentHost";
  import { onDocCommand } from "./commands";

  export let doc: Doc;
  $: documentDoc = { id: doc.id, name: doc.name, ext: doc.ext };
  // One host per file, kept when a refreshed `doc` object arrives (it holds the original).
  let host: ReturnType<typeof createWebDocumentHost>;
  let hostDocId = "";
  $: if (doc.id !== hostDocId) {
    hostDocId = doc.id;
    host = createWebDocumentHost(doc);
  }

  let workspace:
    | {
        copyAll: () => Promise<void>;
        exportText: () => Promise<void>;
        zoomIn: () => void;
        zoomOut: () => void;
        actualSize: () => void;
      }
    | undefined;

  onMount(() => {
    const onView = (event: Event) => {
      const detail = (event as CustomEvent<{ docId?: string; action: string }>).detail;
      if (detail?.docId && detail.docId !== doc.id) return;
      if (detail?.action === "in") workspace?.zoomIn();
      else if (detail?.action === "out") workspace?.zoomOut();
      else if (detail?.action === "actual") workspace?.actualSize();
    };
    window.addEventListener("desk:view", onView);
    const offCommand = onDocCommand(() => doc.id, (command) => {
      if (!workspace) return false;
      if (command === "copyAll") void workspace.copyAll();
      else if (command === "export") void workspace.exportText();
      else return false;
    });
    return () => {
      window.removeEventListener("desk:view", onView);
      offCommand();
    };
  });
</script>

<DocumentWorkspace bind:this={workspace} doc={documentDoc} {host} />
