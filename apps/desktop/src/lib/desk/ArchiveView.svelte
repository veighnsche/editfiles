<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import ArchiveWorkspace from "../workspaces/archive/ArchiveWorkspace.svelte";
  import { createWebArchiveHost } from "../platform/web/archiveHost";
  import { onDocCommand } from "./commands";

  export let doc: Doc;
  $: archiveDoc = { id: doc.id, name: doc.name, ext: doc.ext, size: doc.size };
  // One host per file, kept when a refreshed `doc` object arrives (it holds the original).
  let host: ReturnType<typeof createWebArchiveHost>;
  let hostDocId = "";
  $: if (doc.id !== hostDocId) {
    hostDocId = doc.id;
    host = createWebArchiveHost(doc);
  }

  let workspace: { runTool: (id: string) => void } | undefined;

  // Tools menu: Extract All and Extract To….
  onMount(() =>
    onDocCommand(() => doc.id, (command) => {
      if (!workspace || !command.startsWith("tool:")) return false;
      workspace.runTool(command.slice(5));
    }),
  );
</script>

<ArchiveWorkspace bind:this={workspace} doc={archiveDoc} {host} />
