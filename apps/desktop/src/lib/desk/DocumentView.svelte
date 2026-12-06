<script lang="ts">
  import type { Doc } from "./types";
  import DocumentWorkspace from "../workspaces/document/DocumentWorkspace.svelte";
  import { createWebDocumentHost } from "../platform/web/documentHost";

  export let doc: Doc;
  $: documentDoc = { id: doc.id, name: doc.name, ext: doc.ext };
  $: host = createWebDocumentHost(doc);
</script>

<DocumentWorkspace doc={documentDoc} {host} />
