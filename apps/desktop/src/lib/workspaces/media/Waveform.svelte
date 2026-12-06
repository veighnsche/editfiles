<script lang="ts">
  import { onMount } from "svelte";
  import type { Peak } from "../../media/media";

  export let peaks: Peak[] | null = null;

  let canvas: HTMLCanvasElement | undefined;
  let observer: ResizeObserver | undefined;
  let themeObserver: MutationObserver | undefined;

  onMount(() => {
    if (!canvas) return;
    const parent = canvas.parentElement;
    if (!parent) return;
    observer = new ResizeObserver(() => draw());
    observer.observe(parent);
    themeObserver = new MutationObserver(() => draw());
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    draw();
    return () => {
      observer?.disconnect();
      themeObserver?.disconnect();
    };
  });

  $: if (canvas && peaks) draw();

  function draw() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);

    const styles = getComputedStyle(canvas);
    const wave = styles.getPropertyValue("--media-wave").trim() || "#2f74bd";
    const grid = styles.getPropertyValue("--media-grid").trim() || "rgba(128,128,128,.2)";
    const center = rect.height / 2;
    context.fillStyle = grid;
    context.fillRect(0, Math.round(center), rect.width, 1);

    if (!peaks || peaks.length === 0) return;
    const count = peaks.length;
    const barStep = 2;
    const barWidth = 1.25;
    context.fillStyle = wave;
    for (let x = 0; x < rect.width; x += barStep) {
      const start = Math.floor((x / rect.width) * count);
      const end = Math.max(start + 1, Math.floor(((x + barStep) / rect.width) * count));
      let minimum = 0;
      let maximum = 0;
      for (let index = start; index < end && index < count; index += 1) {
        minimum = Math.min(minimum, peaks[index][0]);
        maximum = Math.max(maximum, peaks[index][1]);
      }
      const top = center - maximum * (center - 2);
      const bottom = center - minimum * (center - 2);
      const height = Math.max(1, bottom - top);
      context.fillRect(x, top, barWidth, height);
    }
  }
</script>

<canvas bind:this={canvas} class="waveform" aria-hidden="true"></canvas>

<style>
  .waveform {
    display: block;
    width: 100%;
    height: 100%;
    color: var(--media-wave);
  }
</style>
