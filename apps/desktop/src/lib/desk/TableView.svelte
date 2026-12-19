<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import TableWorkspace from "../workspaces/table/TableWorkspace.svelte";
  import { createWebTableHost } from "../platform/web/tableHost";
  import { onDocCommand, provideHistory } from "./commands";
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
        copyAll: () => Promise<void>;
        runTransform: (id: string) => void;
        undo: () => void;
        redo: () => void;
        historyLabels: () => { undo: string | null; redo: string | null };
      }
    | undefined;

  $: delimited = doc.ext === "csv" || doc.ext === "tsv";

  onMount(() => {
    // The grid keeps its own history: Edit > Undo / Redo name its steps (docs/VISUAL_AUDIT.md 2.7).
    const offHistory = provideHistory(doc.id, () => workspace?.historyLabels() ?? { undo: null, redo: null });
    const offCommand = onDocCommand(() => doc.id, (command) => {
      if (!workspace) return false;
      if (command === "undo") workspace.undo();
      else if (command === "redo") workspace.redo();
      else if (command === "save") void workspace.save();
      else if (command === "saveCopy") void workspace.saveCopy();
      else if (command === "export") void workspace.exportCsv();
      else if (command === "download") void workspace.exportCsv(delimited ? doc.name : exportName(doc.name, "csv"));
      else if (command === "find") void workspace.find();
      else if (command === "copyAll") void workspace.copyAll();
      else if (command.startsWith("transform:")) workspace.runTransform(command.slice(10));
      else if (command === "revert") {
        if (window.confirm(`Revert ${doc.name} to the original? Your edits will be lost.`)) void workspace.revert();
      }
    });
    return () => {
      offHistory();
      offCommand();
    };
  });
</script>

<TableWorkspace bind:this={workspace} doc={tableDoc} {host} />
