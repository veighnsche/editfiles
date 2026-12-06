<script lang="ts">
  import { get } from "svelte/store";
  import type { DeskWin } from "./types";
  import BatchWorkspace from "../workspaces/batch/BatchWorkspace.svelte";
  import { createWebBatchHost } from "../platform/web/batchHost";
  import { closeWindow, deskMetrics, openPage } from "./state";

  export let win: DeskWin;

  const host = createWebBatchHost();

  function goHome() {
    const { w, h } = get(deskMetrics);
    closeWindow(win.id);
    openPage("files", w, h);
  }
</script>

<BatchWorkspace {host} onHome={goHome} onBusyChange={() => undefined} />
