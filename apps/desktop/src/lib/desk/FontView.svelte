<script lang="ts">
  import type { Doc } from "./types";
  import FontWorkspace from "../workspaces/font/FontWorkspace.svelte";
  import { createWebFontHost } from "../platform/web/fontHost";

  export let doc: Doc;
  $: fontDoc = { id: doc.id, name: doc.name, ext: doc.ext, size: doc.size };
  // One host per file, kept when a refreshed `doc` object arrives (it holds the original).
  let host: ReturnType<typeof createWebFontHost>;
  let hostDocId = "";
  $: if (doc.id !== hostDocId) {
    hostDocId = doc.id;
    host = createWebFontHost(doc);
  }
</script>

<FontWorkspace doc={fontDoc} {host} />
