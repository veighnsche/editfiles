<script lang="ts">
  import { onDestroy } from "svelte";
  import type { CropRect } from "../../media/media";

  export let rect: CropRect = { x: 0, y: 0, width: 1, height: 1 };
  export let aspect: number | null = null;
  export let onchange: (rect: CropRect) => void = () => {};

  type Handle = "move" | "nw" | "ne" | "sw" | "se";

  let root: HTMLDivElement | undefined;
  let drag: Handle | null = null;
  let pointerStart = { x: 0, y: 0 };
  let rectStart: CropRect = { x: 0, y: 0, width: 1, height: 1 };

  const minimum = 0.02;

  function clamp(value: number, low: number, high: number): number {
    return Math.min(high, Math.max(low, value));
  }

  function normalized(value: CropRect): CropRect {
    const width = clamp(value.width, minimum, 1);
    const height = clamp(value.height, minimum, 1);
    return {
      x: clamp(value.x, 0, 1 - width),
      y: clamp(value.y, 0, 1 - height),
      width,
      height,
    };
  }

  function startDrag(event: PointerEvent, handle: Handle) {
    if (!root) return;
    event.preventDefault();
    event.stopPropagation();
    drag = handle;
    pointerStart = { x: event.clientX, y: event.clientY };
    rectStart = { ...rect };
    window.addEventListener("pointermove", moveDrag);
    window.addEventListener("pointerup", endDrag);
  }

  function moveDrag(event: PointerEvent) {
    if (!drag || !root) return;
    const bounds = root.getBoundingClientRect();
    if (bounds.width < 1 || bounds.height < 1) return;
    const deltaX = (event.clientX - pointerStart.x) / bounds.width;
    const deltaY = (event.clientY - pointerStart.y) / bounds.height;
    let next: CropRect;

    if (drag === "move") {
      next = {
        ...rectStart,
        x: clamp(rectStart.x + deltaX, 0, 1 - rectStart.width),
        y: clamp(rectStart.y + deltaY, 0, 1 - rectStart.height),
      };
    } else {
      const left =
        drag === "nw" || drag === "sw"
          ? clamp(rectStart.x + deltaX, 0, rectStart.x + rectStart.width - minimum)
          : rectStart.x;
      const top =
        drag === "nw" || drag === "ne"
          ? clamp(rectStart.y + deltaY, 0, rectStart.y + rectStart.height - minimum)
          : rectStart.y;
      const right =
        drag === "ne" || drag === "se"
          ? clamp(
              rectStart.x + rectStart.width + deltaX,
              rectStart.x + minimum,
              1,
            )
          : rectStart.x + rectStart.width;
      const bottom =
        drag === "sw" || drag === "se"
          ? clamp(
              rectStart.y + rectStart.height + deltaY,
              rectStart.y + minimum,
              1,
            )
          : rectStart.y + rectStart.height;

      next = {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
      };

      if (aspect && aspect > 0) {
        const pixelAspect = (next.width * bounds.width) / (next.height * bounds.height);
        if (pixelAspect > aspect) {
          const targetWidth = (next.height * bounds.height * aspect) / bounds.width;
          if (drag === "nw" || drag === "sw") {
            next.x = right - targetWidth;
          }
          next.width = targetWidth;
        } else {
          const targetHeight = (next.width * bounds.width) / aspect / bounds.height;
          if (drag === "nw" || drag === "ne") {
            next.y = bottom - targetHeight;
          }
          next.height = targetHeight;
        }
        next = normalized(next);
      }
    }

    rect = normalized(next);
    onchange(rect);
  }

  function endDrag() {
    drag = null;
    window.removeEventListener("pointermove", moveDrag);
    window.removeEventListener("pointerup", endDrag);
  }

  onDestroy(() => {
    endDrag();
  });

  function edge(value: number): string {
    return `clamp(7px, ${value * 100}%, calc(100% - 7px))`;
  }

  function corner(handle: Exclude<Handle, "move">): { left: string; top: string } {
    const left = edge(
      handle === "nw" || handle === "sw"
        ? rect.x
        : rect.x + rect.width,
    );
    const top = edge(
      handle === "nw" || handle === "ne"
        ? rect.y
        : rect.y + rect.height,
    );
    return { left, top };
  }
</script>

<div class="crop-root" bind:this={root}>
  <div
    class="crop-box"
    role="application"
    aria-label="Crop area"
    style:left={`${rect.x * 100}%`}
    style:top={`${rect.y * 100}%`}
    style:width={`${rect.width * 100}%`}
    style:height={`${rect.height * 100}%`}
    onpointerdown={(event) => startDrag(event, "move")}
  >
    <span class="third v one"></span>
    <span class="third v two"></span>
    <span class="third h one"></span>
    <span class="third h two"></span>
    <span class="crop-size">{Math.round(rect.width * 100)}% × {Math.round(rect.height * 100)}%</span>
  </div>
  {#each ["nw", "ne", "sw", "se"] as handle}
    <button
      class="crop-handle {handle}"
      type="button"
      aria-label={`Resize crop ${handle}`}
      style:left={corner(handle as Exclude<Handle, "move">).left}
      style:top={corner(handle as Exclude<Handle, "move">).top}
      onpointerdown={(event) => startDrag(event, handle as Handle)}
    ></button>
  {/each}
</div>

<style>
  /* The one crop overlay style, used by video and image crop (docs/VISUAL_AUDIT.md 2.15).
     It sits on a picture, so its colours are fixed rather than themed. */
  .crop-root {
    --crop-line: color-mix(in srgb, var(--color-white) 80%, transparent);
    --crop-third: color-mix(in srgb, var(--color-white) 24%, transparent);
    --crop-shade: color-mix(in srgb, var(--color-gray-900) 52%, transparent);
    --crop-label: color-mix(in srgb, var(--color-gray-900) 65%, transparent);
    --crop-edge: color-mix(in srgb, var(--color-gray-900) 55%, transparent);
    position: absolute;
    inset: 0;
    z-index: 4;
    overflow: hidden;
    pointer-events: none;
  }
  .crop-box {
    position: absolute;
    box-shadow: 0 0 0 9999px var(--crop-shade);
    border: 1px solid var(--crop-line);
    cursor: move;
    touch-action: none;
    pointer-events: auto;
  }
  .crop-box:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .third {
    position: absolute;
    background: var(--crop-third);
    pointer-events: none;
  }
  .third.v { top: 0; bottom: 0; width: 1px; }
  .third.v.one { left: 33.333%; }
  .third.v.two { left: 66.666%; }
  .third.h { left: 0; right: 0; height: 1px; }
  .third.h.one { top: 33.333%; }
  .third.h.two { top: 66.666%; }
  .crop-size {
    position: absolute;
    left: 6px;
    top: 6px;
    padding: 2px 5px;
    border-radius: var(--radius-inline);
    background: var(--crop-label);
    color: var(--color-white);
    font-size: var(--text-2xs);
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .crop-handle {
    position: absolute;
    z-index: 2;
    width: 14px;
    height: 14px;
    padding: 0;
    border: 1px solid var(--crop-edge);
    border-radius: var(--radius-inline);
    background: var(--color-white);
    transform: translate(-50%, -50%);
    cursor: nwse-resize;
    touch-action: none;
    pointer-events: auto;
  }
  .crop-handle.ne,
  .crop-handle.sw { cursor: nesw-resize; }
  .crop-handle:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
</style>
