<script lang="ts">
  import type { Doc } from "./types";
  import FontWorkspace from "../workspaces/font/FontWorkspace.svelte";
  import { createWebFontHost } from "../platform/web/fontHost";

  export let doc: Doc;
  $: fontDoc = { id: doc.id, name: doc.name, ext: doc.ext, size: doc.size };
  $: host = createWebFontHost(doc);
</script>

<FontWorkspace doc={fontDoc} {host} />
