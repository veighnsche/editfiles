<script lang="ts">
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import type { DeskWin } from "./types";
  import BatchWorkspace from "../workspaces/batch/BatchWorkspace.svelte";
  import { createWebBatchHost } from "../platform/web/batchHost";
  import { BATCH_ADD_EVENT, closeWindow, deskMetrics, openPage } from "./state";

  export let win: DeskWin;

  const host = createWebBatchHost();
  let workspace: { addPaths: (refs: string[]) => Promise<void> } | undefined;

  // Files sends more files to an open Batch window.
  onMount(() => {
    const onAdd = (event: Event) => {
      const refs = (event as CustomEvent<string[]>).detail;
      if (Array.isArray(refs)) void workspace?.addPaths(refs);
    };
    window.addEventListener(BATCH_ADD_EVENT, onAdd);
    return () => window.removeEventListener(BATCH_ADD_EVENT, onAdd);
  });

  function goHome() {
    const { w, h } = get(deskMetrics);
    closeWindow(win.id);
    openPage("files", w, h);
  }
</script>

<BatchWorkspace bind:this={workspace} {host} embedded seedPaths={win.batchSeed ?? []} onHome={goHome} onBusyChange={() => undefined} />
