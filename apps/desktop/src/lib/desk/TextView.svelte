<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import TextWorkspace from "../workspaces/text/TextWorkspace.svelte";
  import { createWebTextHost } from "../platform/web/textHost";
  import { onDocCommand } from "./commands";
  import { showToast } from "./ui";
  import { ACTIONS } from "../vocabulary";

  export let doc: Doc;
  $: textDoc = { id: doc.id, name: doc.name, ext: doc.ext };
  // One host per file, kept when a refreshed `doc` object arrives (it holds the original).
  let host: ReturnType<typeof createWebTextHost>;
  let hostDocId = "";
  $: if (doc.id !== hostDocId) {
    hostDocId = doc.id;
    host = createWebTextHost(doc);
  }

  let workspace:
    | {
        save: () => Promise<boolean>;
        saveCopy: () => Promise<void>;
        revert: () => Promise<void>;
        setText: (text: string) => void;
        currentText: () => string;
        find: (replace?: boolean) => Promise<void>;
        runTransform: (id: string) => void;
      }
    | undefined;

  async function revert() {
    if (!workspace) return;
    const before = workspace.currentText();
    await workspace.revert();
    showToast("Back to the original.", [{ label: ACTIONS.undo, run: () => workspace?.setText(before) }]);
  }

  onMount(() =>
    onDocCommand(() => doc.id, (command) => {
      if (!workspace) return false;
      if (command === "save") void workspace.save();
      else if (command === "saveCopy" || command === "export") void workspace.saveCopy();
      else if (command === "download") void host.saveCopy(workspace.currentText(), doc.name);
      else if (command === "revert") void revert();
      else if (command === "find") void workspace.find();
      else if (command.startsWith("transform:")) workspace.runTransform(command.slice(10));
      else return false;
    }),
  );
</script>

<TextWorkspace bind:this={workspace} doc={textDoc} {host} />
