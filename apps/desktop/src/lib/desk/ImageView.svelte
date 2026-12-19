<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import ImageWorkspace from "../workspaces/image/ImageWorkspace.svelte";
  import { createWebImageHost } from "../platform/web/imageHost";
  import { onDocCommand } from "./commands";

  export let doc: Doc;

  let workspace:
    | {
        setMode: (mode: "fit" | "actual") => void;
        save: () => Promise<boolean>;
        saveCopy: (name?: string) => Promise<void>;
        revert: () => Promise<void>;
        copyImage: () => Promise<void>;
        runTool: (id: string) => void;
        openExport: () => void;
      }
    | undefined;

  $: imageDoc = {
    id: doc.id,
    name: doc.name,
    ext: doc.ext,
    size: doc.size,
    width: doc.width,
    height: doc.height,
  };
  // One host per file: it holds the working images, so a refreshed `doc` object (an edit, a
  // rename) must not replace it.
  let host: ReturnType<typeof createWebImageHost>;
  let hostDocId = "";
  $: if (doc.id !== hostDocId) {
    hostDocId = doc.id;
    host = createWebImageHost(doc);
  }

  onMount(() => {
    const onView = (event: Event) => {
      const detail = (event as CustomEvent<{ docId?: string; action: string }>).detail;
      if (detail?.docId && detail.docId !== doc.id) return;
      if (detail?.action === "fit") workspace?.setMode("fit");
      else if (detail?.action === "actual") workspace?.setMode("actual");
    };
    window.addEventListener("desk:view", onView);
    const offCommand = onDocCommand(() => doc.id, (command) => {
      if (!workspace) return false;
      // Image edits live in this window only, so Save downloads the edited image.
      if (command === "save" || command === "download") void workspace.saveCopy(doc.name);
      else if (command === "saveCopy") void workspace.saveCopy();
      else if (command === "export") workspace.openExport();
      else if (command === "revert") void workspace.revert();
      else if (command === "copyAll") void workspace.copyImage();
      else if (command.startsWith("tool:")) workspace.runTool(command.slice(5));
      else return false;
    });
    return () => {
      window.removeEventListener("desk:view", onView);
      offCommand();
    };
  });
</script>

<ImageWorkspace bind:this={workspace} doc={imageDoc} {host} />
