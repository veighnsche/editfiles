<script lang="ts">
  import type { Doc } from "./types";
  import TextWorkspace from "../workspaces/text/TextWorkspace.svelte";
  import { createWebTextHost } from "../platform/web/textHost";

  export let doc: Doc;
  $: textDoc = { id: doc.id, name: doc.name, ext: doc.ext };
  $: host = createWebTextHost(doc);
</script>

<TextWorkspace doc={textDoc} {host} />
