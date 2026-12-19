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
        goToLine: () => Promise<void>;
        copyAll: () => Promise<void>;
        zoomIn: () => void;
        zoomOut: () => void;
        actualSize: () => void;
        runTransform: (id: string) => void;
      }
    | undefined;

  async function revert() {
    if (!workspace) return;
    const before = workspace.currentText();
    await workspace.revert();
    showToast("Back to the original.", [{ label: ACTIONS.undo, run: () => workspace?.setText(before) }]);
  }

  onMount(() => {
    const onView = (event: Event) => {
      const detail = (event as CustomEvent<{ docId?: string; action: string }>).detail;
      if (detail?.docId && detail.docId !== doc.id) return;
      if (detail?.action === "in") workspace?.zoomIn();
      else if (detail?.action === "out") workspace?.zoomOut();
      else if (detail?.action === "actual") workspace?.actualSize();
    };
    window.addEventListener("desk:view", onView);
    const offCommand = onDocCommand(() => doc.id, (command) => {
      if (!workspace) return false;
      if (command === "save") void workspace.save();
      else if (command === "saveCopy" || command === "export") void workspace.saveCopy();
      else if (command === "download") void host.saveCopy(workspace.currentText(), doc.name);
      else if (command === "revert") void revert();
      else if (command === "find") void workspace.find();
      else if (command === "goToLine") void workspace.goToLine();
      else if (command === "copyAll") void workspace.copyAll();
      else if (command.startsWith("transform:")) workspace.runTransform(command.slice(10));
      else return false;
    });
    return () => {
      window.removeEventListener("desk:view", onView);
      offCommand();
    };
  });
</script>

<TextWorkspace bind:this={workspace} doc={textDoc} {host} />
