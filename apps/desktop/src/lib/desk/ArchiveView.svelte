<script lang="ts">
  import type { Doc } from "./types";
  import ArchiveWorkspace from "../workspaces/archive/ArchiveWorkspace.svelte";
  import { createWebArchiveHost } from "../platform/web/archiveHost";

  export let doc: Doc;
  $: archiveDoc = { id: doc.id, name: doc.name, ext: doc.ext, size: doc.size };
  // One host per file, kept when a refreshed `doc` object arrives (it holds the original).
  let host: ReturnType<typeof createWebArchiveHost>;
  let hostDocId = "";
  $: if (doc.id !== hostDocId) {
    hostDocId = doc.id;
    host = createWebArchiveHost(doc);
  }
</script>

<ArchiveWorkspace doc={archiveDoc} {host} />
