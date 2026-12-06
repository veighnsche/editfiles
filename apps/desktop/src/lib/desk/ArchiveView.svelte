<script lang="ts">
  import type { Doc } from "./types";
  import ArchiveWorkspace from "../workspaces/archive/ArchiveWorkspace.svelte";
  import { createWebArchiveHost } from "../platform/web/archiveHost";

  export let doc: Doc;
  $: archiveDoc = { id: doc.id, name: doc.name, ext: doc.ext, size: doc.size };
  $: host = createWebArchiveHost(doc);
</script>

<ArchiveWorkspace doc={archiveDoc} {host} />
