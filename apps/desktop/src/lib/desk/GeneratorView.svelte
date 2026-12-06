<script lang="ts">
  import { onDestroy } from "svelte";
  import GeneratorWorkspace from "../workspaces/generator/GeneratorWorkspace.svelte";
  import { createWebGeneratorHost } from "../platform/web/generatorHost";

  const host = createWebGeneratorHost();

  onDestroy(() => host.dispose?.());
</script>

<GeneratorWorkspace {host} />
