<script lang="ts">
  import type { Doc } from "./types";
  import TableWorkspace from "../workspaces/table/TableWorkspace.svelte";
  import { createWebTableHost } from "../platform/web/tableHost";

  export let doc: Doc;

  $: tableDoc = { id: doc.id, name: doc.name, ext: doc.ext };
  $: host = createWebTableHost(doc);
</script>

<TableWorkspace doc={tableDoc} {host} />
