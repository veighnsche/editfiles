<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import TableWorkspace from "../workspaces/table/TableWorkspace.svelte";
  import { createWebTableHost } from "../platform/web/tableHost";
  import { onDocCommand } from "./commands";
  import { exportName } from "../vocabulary";

  export let doc: Doc;

  $: tableDoc = { id: doc.id, name: doc.name, ext: doc.ext };
  // One host per file, kept when a refreshed `doc` object arrives (it holds the original).
  let host: ReturnType<typeof createWebTableHost>;
  let hostDocId = "";
  $: if (doc.id !== hostDocId) {
    hostDocId = doc.id;
    host = createWebTableHost(doc);
  }

  let workspace:
    | {
        save: () => Promise<boolean>;
        saveCopy: () => Promise<void>;
        revert: () => Promise<void>;
        exportCsv: (name?: string) => Promise<void>;
        find: () => Promise<void>;
        runTransform: (id: string) => void;
      }
    | undefined;

  $: delimited = doc.ext === "csv" || doc.ext === "tsv";

  onMount(() =>
    onDocCommand(() => doc.id, (command) => {
      if (!workspace) return false;
      if (command === "save") void workspace.save();
      else if (command === "saveCopy") void workspace.saveCopy();
      else if (command === "export") void workspace.exportCsv();
      else if (command === "download") void workspace.exportCsv(delimited ? doc.name : exportName(doc.name, "csv"));
      else if (command === "find") void workspace.find();
      else if (command.startsWith("transform:")) workspace.runTransform(command.slice(10));
      else if (command === "revert") {
        if (window.confirm(`Revert ${doc.name} to the original? Your edits will be lost.`)) void workspace.revert();
      }
    }),
  );
</script>

<TableWorkspace bind:this={workspace} doc={tableDoc} {host} />
