<script lang="ts">
  import { onDestroy } from "svelte";
  import type { DeskWin } from "./types";
  import GeneratorWorkspace from "../workspaces/generator/GeneratorWorkspace.svelte";
  import { isTemplateMode } from "../workspaces/generator/templates";
  import { createWebGeneratorHost } from "../platform/web/generatorHost";
  import { updateWindowTitle } from "./state";

  export let win: DeskWin;

  const host = createWebGeneratorHost();
  const initialMode = isTemplateMode(win.templateMode) ? win.templateMode : undefined;

  onDestroy(() => host.dispose?.());
</script>

<GeneratorWorkspace {host} {initialMode} onTitle={(title) => updateWindowTitle(win.id, title)} />
