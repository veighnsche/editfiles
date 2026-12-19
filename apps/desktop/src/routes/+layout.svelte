<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import "../lib/tokens.css";
  import "../lib/app.css";
  import "../lib/workspaces/layout.css";
  import { sprite } from "../lib/sprite";
  import { mediaSprite } from "../lib/media/sprite";
  import { initPwa, isDesktopHost } from "../lib/desk/pwa";
  import { installGlobalErrorCapture } from "../lib/desk/telemetry";

  onMount(() => {
    installGlobalErrorCapture();
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", document.documentElement.dataset.theme === "dark" ? "#1b2125" : "#f4f2ed");
    initPwa();
    if (import.meta.env.DEV) void import("../lib/dev/hangMeter").then((m) => m.startHangMeter());
    if (import.meta.env.PROD && location.pathname === "/" && !isDesktopHost()) void goto("/desk");
  });
</script>

{@html sprite}
{@html mediaSprite}
<slot />
