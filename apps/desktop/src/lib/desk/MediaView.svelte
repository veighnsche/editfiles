<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { onDocCommand } from "./commands";
  import MediaWorkspace from "../workspaces/media/MediaWorkspace.svelte";
  import { createWebMediaHost } from "../platform/web/mediaHost";
  import { formatBytes } from "../media/media";
  import type { MediaStatus } from "../media/media";
  import type { Doc } from "./types";

  export let doc: Doc;

  let host = createWebMediaHost(doc);
  let loadedDocId = doc.id;
  let status: MediaStatus = {
    size: formatBytes(doc.size),
    duration: "00:00.000",
    selection: "00:00.000",
    zoom: 100,
    saved: "Original untouched",
    mode: "Original preview",
  };

  $: if (doc.id !== loadedDocId) {
    void host.dispose();
    host = createWebMediaHost(doc);
    loadedDocId = doc.id;
  }

  let workspace: { exportCopy: () => void; saveCopyFile: () => void; revert: () => void } | undefined;

  onMount(() =>
    onDocCommand(() => doc.id, (command) => {
      if (!workspace) return false;
      // Video and audio edits are written as a new file, so Save and Download lead to Export.
      if (command === "saveCopy") workspace.saveCopyFile();
      else if (command === "revert") workspace.revert();
      else workspace.exportCopy();
    }),
  );

  onDestroy(() => {
    void host.dispose();
  });

  function handleStatus(next: MediaStatus) {
    status = next;
  }
</script>

{#key doc.id}
  <MediaWorkspace
    bind:this={workspace}
    doc={{ id: doc.id, name: doc.name, ext: doc.ext, size: doc.size }}
    {host}
    onNotify={(message) => host.notify(message)}
    onStatus={handleStatus}
  />
{/key}

<footer class="desk-window-footer">
  <span>{status.duration}</span>
  <span>{formatBytes(doc.size)}</span>
  <span>{doc.ext.toUpperCase()}</span>
  <span class="desk-footer-right">{status.saved}</span>
</footer>
