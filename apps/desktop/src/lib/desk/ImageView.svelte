<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import ImageWorkspace from "../workspaces/image/ImageWorkspace.svelte";
  import { createWebImageHost } from "../platform/web/imageHost";

  export let doc: Doc;

  let workspace: { setMode: (mode: "fit" | "actual") => void } | undefined;

  $: imageDoc = {
    id: doc.id,
    name: doc.name,
    ext: doc.ext,
    size: doc.size,
    width: doc.width,
    height: doc.height,
  };
  $: host = createWebImageHost(doc);

  onMount(() => {
    const onView = (event: Event) => {
      const detail = (event as CustomEvent<{ action: string }>).detail;
      if (detail?.action === "fit") workspace?.setMode("fit");
      else if (detail?.action === "actual") workspace?.setMode("actual");
    };
    window.addEventListener("desk:view", onView);
    return () => window.removeEventListener("desk:view", onView);
  });
</script>

<ImageWorkspace bind:this={workspace} doc={imageDoc} {host} />
