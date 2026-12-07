<script lang="ts">
  import type { Doc } from "./types";
  import DocumentWorkspace from "../workspaces/document/DocumentWorkspace.svelte";
  import { createWebDocumentHost } from "../platform/web/documentHost";

  export let doc: Doc;
  $: documentDoc = { id: doc.id, name: doc.name, ext: doc.ext };
  // One host per file, kept when a refreshed `doc` object arrives (it holds the original).
  let host: ReturnType<typeof createWebDocumentHost>;
  let hostDocId = "";
  $: if (doc.id !== hostDocId) {
    hostDocId = doc.id;
    host = createWebDocumentHost(doc);
  }
</script>

<DocumentWorkspace doc={documentDoc} {host} />
