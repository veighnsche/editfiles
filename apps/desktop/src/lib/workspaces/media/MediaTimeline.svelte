<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import Waveform from "./Waveform.svelte";
  import {
    clamp,
    formatDuration,
    formatRuler,
    formatTimecode,
    frameDuration,
    snapToFrame,
    type Peak,
  } from "../../media/media";

  export let duration = 0;
  export let inPoint = 0;
  export let outPoint = 0;
  export let playhead = 0;
  export let fps = 0;
  export let peaks: Peak[] | null = null;
  export let hasVideo = false;
  export let hasAudio = false;
  export let snap = true;
  export let zoom = 1;
  export let playing = false;

  export let waveformState: "idle" | "loading" | "ready" | "error" = "idle";
  export let waveformError = "";
  export let waveformProgress: number | null = null;
  export let filmstripUrl = "";
  export let filmstripState: "idle" | "loading" | "ready" | "error" = "idle";
  export let filmstripError = "";
  export let filmstripProgress: number | null = null;

  export let onSeek: (time: number) => void = () => {};
  export let onInPreview: (time: number) => void = () => {};
  export let onOutPreview: (time: number) => void = () => {};
  export let onInCommit: (time: number) => void = () => {};
  export let onOutCommit: (time: number) => void = () => {};
  export let onZoom: (zoom: number) => void = () => {};
  export let onSnapToggle: () => void = () => {};
  export let onTogglePlay: () => void = () => {};
  export let onCancelWaveform: () => void = () => {};
  export let onCancelFilmstrip: () => void = () => {};
  export let onRetryWaveform: () => void = () => {};
  export let onRetryFilmstrip: () => void = () => {};

  let viewport: HTMLDivElement | undefined;
  let content: HTMLDivElement | undefined;
  let measuredWidth = 0;
  let resizeObserver: ResizeObserver | undefined;
  let lastZoom = zoom;

  type DragMode = "in" | "out" | "seek" | null;
  let drag: DragMode = null;
  let dragValue = 0;

  $: if (viewport && !resizeObserver) {
    resizeObserver = new ResizeObserver((entries) => {
      measuredWidth = entries[0]?.contentRect.width ?? viewport?.clientWidth ?? 0;
    });
    resizeObserver.observe(viewport);
    measuredWidth = viewport.clientWidth;
  }

  onDestroy(() => {
    resizeObserver?.disconnect();
    window.removeEventListener("pointermove", moveDrag);
    window.removeEventListener("pointerup", endDrag);
  });

  $: if (zoom !== lastZoom) {
    lastZoom = zoom;
    void tick().then(() => centerOnPlayhead());
  }

  $: step = niceStep(duration, Math.max(1, measuredWidth * zoom));
  $: ticks = buildTicks(duration, step);
  $: minimumRange = Math.max(frameDuration(fps), 0.01);

  function centerOnPlayhead() {
    if (!viewport || duration <= 0) return;
    const target = (playhead / duration) * viewport.scrollWidth;
    viewport.scrollLeft = clamp(
      target - viewport.clientWidth / 2,
      0,
      Math.max(0, viewport.scrollWidth - viewport.clientWidth),
    );
  }

  function niceStep(total: number, width: number): number {
    if (!(total > 0)) return 1;
    const target = total / Math.max(1, width / 88);
    const steps = [
      0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600,
    ];
    return steps.find((value) => value >= target) ?? 7200;
  }

  function buildTicks(total: number, stepSize: number): number[] {
    if (!(total > 0)) return [];
    const count = Math.floor(total / stepSize);
    const result: number[] = [];
    for (let index = 0; index <= count; index += 1) {
      result.push(index * stepSize);
    }
    if (!result.length || result[result.length - 1] < total - stepSize * 0.2) {
      result.push(total);
    }
    return result;
  }

  function tickLabel(value: number, stepSize: number): string {
    if (stepSize >= 1) return formatRuler(value);
    const minutes = Math.floor(value / 60);
    const seconds = (value % 60).toFixed(1).padStart(4, "0");
    return `${minutes}:${seconds}`;
  }

  function percent(value: number): number {
    if (!(duration > 0)) return 0;
    return clamp((value / duration) * 100, 0, 100);
  }

  function snapValue(value: number, exclude?: "in" | "out"): number {
    if (!snap) return clamp(value, 0, duration);
    let next = snapToFrame(value, fps);
    const threshold = duration > 0 ? (8 / Math.max(1, measuredWidth * zoom)) * duration : 0;
    const anchors = [0, duration, playhead];
    if (exclude !== "in") anchors.push(inPoint);
    if (exclude !== "out") anchors.push(outPoint);
    for (const anchor of anchors) {
      if (Math.abs(next - anchor) <= threshold) {
        next = anchor;
        break;
      }
    }
    return clamp(next, 0, duration);
  }

  function timeFromEvent(event: PointerEvent): number {
    if (!content || duration <= 0) return 0;
    const rect = content.getBoundingClientRect();
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    return (x / rect.width) * duration;
  }

  function startDrag(event: PointerEvent) {
    if (!content || duration <= 0) return;
    const target = event.target as HTMLElement;
    const handle = target.closest("[data-handle]")?.getAttribute("data-handle");
    drag = handle === "in" ? "in" : handle === "out" ? "out" : "seek";
    event.preventDefault();
    window.addEventListener("pointermove", moveDrag);
    window.addEventListener("pointerup", endDrag);
    moveDrag(event);
  }

  function moveDrag(event: PointerEvent) {
    if (!drag) return;
    const raw = timeFromEvent(event);
    if (drag === "seek") {
      dragValue = snapValue(raw);
      onSeek(dragValue);
      return;
    }
    if (drag === "in") {
      dragValue = clamp(
        snapValue(raw, "in"),
        0,
        Math.max(0, outPoint - minimumRange),
      );
      onInPreview(dragValue);
      return;
    }
    dragValue = clamp(
      snapValue(raw, "out"),
      Math.min(duration, inPoint + minimumRange),
      duration,
    );
    onOutPreview(dragValue);
  }

  function endDrag(event: PointerEvent) {
    if (!drag) return;
    const mode = drag;
    moveDrag(event);
    if (mode === "in") onInCommit(dragValue);
    else if (mode === "out") onOutCommit(dragValue);
    else onSeek(dragValue);
    drag = null;
    window.removeEventListener("pointermove", moveDrag);
    window.removeEventListener("pointerup", endDrag);
  }

  function setInAtPlayhead() {
    if (duration <= 0) return;
    onInCommit(clamp(playhead, 0, Math.max(0, outPoint - minimumRange)));
  }

  function setOutAtPlayhead() {
    if (duration <= 0) return;
    onOutCommit(clamp(playhead, Math.min(duration, inPoint + minimumRange), duration));
  }

  function adjustHandle(event: KeyboardEvent, which: "in" | "out") {
    const direction =
      event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!direction) return;
    event.preventDefault();
    const step = frameDuration(fps) * (event.shiftKey ? Math.max(1, Math.round(1 / frameDuration(fps))) : 1);
    if (which === "in") {
      onInCommit(
        clamp(inPoint + direction * step, 0, Math.max(0, outPoint - minimumRange)),
      );
    } else {
      onOutCommit(
        clamp(
          outPoint + direction * step,
          Math.min(duration, inPoint + minimumRange),
          duration,
        ),
      );
    }
  }

  function handleKeydown(event: KeyboardEvent) {
    if (!duration) return;
    if (event.key === " ") {
      event.preventDefault();
      onTogglePlay();
      return;
    }
    const step = frameDuration(fps);
    const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (direction) {
      event.preventDefault();
      const move = step * (event.shiftKey ? Math.max(1, Math.round(1 / step)) : 1);
      const next = clamp(playhead + direction * move, 0, duration);
      onSeek(next);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      onSeek(0);
    } else if (event.key === "End") {
      event.preventDefault();
      onSeek(duration);
    } else if (event.key === "i" || event.key === "I") {
      event.preventDefault();
      setInAtPlayhead();
    } else if (event.key === "o" || event.key === "O") {
      event.preventDefault();
      setOutAtPlayhead();
    }
  }

  function progressLabel(value: number | null): string {
    return value === null || value < 0 ? "" : `${Math.round(value)}%`;
  }
</script>

<div class="timeline" class:audio-only={!hasVideo && hasAudio} aria-label="Media timeline">
  <div class="tl-head">
    <span class="tl-title">Timeline</span>
    {#if duration > 0}
      <span class="tl-sub">{formatDuration(outPoint - inPoint)} selected</span>
    {/if}
    <span class="spacer"></span>
    <button
      class="tl-tool"
      type="button"
      title="Zoom out"
      aria-label="Zoom out"
      disabled={zoom <= 1}
      onclick={() => onZoom(Math.max(1, zoom / 2))}
    >
      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-zoom-out" /></svg>
    </button>
    <button
      class="tl-tool"
      type="button"
      title="Zoom in"
      aria-label="Zoom in"
      disabled={zoom >= 8}
      onclick={() => onZoom(Math.min(8, zoom * 2))}
    >
      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-zoom" /></svg>
    </button>
    <button class="tl-tool" type="button" title="Fit timeline" aria-label="Fit timeline" onclick={() => onZoom(1)}>
      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-fit" /></svg>
    </button>
    <span class="zoom-label">{Math.round(zoom * 100)}%</span>
    <button
      class="tl-tool"
      class:on={snap}
      type="button"
      title={snap ? "Snap is on" : "Snap is off"}
      aria-pressed={snap}
      onclick={onSnapToggle}
    >
      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-snap" /></svg>
      Snap
    </button>
  </div>

  {#if duration <= 0}
    <div class="tl-empty">Duration unavailable. The timeline cannot be shown.</div>
  {:else}
    <div class="tl-body">
      <div class="gutter" aria-hidden="true">
        <div class="gutter-ruler"></div>
        {#if hasVideo}
          <div class="track-label"><svg class="ico" viewBox="0 0 24 24"><use href="#i-eye" /></svg><b>V1</b></div>
        {/if}
        {#if hasAudio}
          <div class="track-label" class:only={!hasVideo}><svg class="ico" viewBox="0 0 24 24"><use href="#i-waveform" /></svg><b>A1</b></div>
        {/if}
      </div>

      <div class="tl-scroll" bind:this={viewport}>
        <div
          class="tl-content"
          bind:this={content}
          style:width={`${zoom * 100}%`}
          role="group"
          aria-label="Timeline tracks"
        >
          <button
            class="scrub-surface"
            type="button"
            aria-label="Seek in the timeline"
            onpointerdown={startDrag}
            onkeydown={handleKeydown}
          ></button>
          <div class="ruler">
            {#each ticks as tickValue}
              <span class="tick" style:left={`${percent(tickValue)}%`}></span>
              <span
                class="tick-label"
                class:first={tickValue === 0}
                class:last={tickValue >= duration - 0.001}
                style:left={`${percent(tickValue)}%`}>{tickLabel(tickValue, step)}</span
              >
            {/each}
          </div>

          {#if hasVideo}
            <div class="track video">
              {#if filmstripState === "ready" && filmstripUrl}
                <div class="filmstrip" style:background-image={`url("${filmstripUrl}")`}></div>
              {:else}
                <div class="track-state">
                  {#if filmstripState === "loading"}
                    <span>Building filmstrip…</span>
                    {#if filmstripProgress !== null}
                      <span class="progress">{progressLabel(filmstripProgress)}</span>
                    {/if}
                    <button class="state-action" type="button" onclick={onCancelFilmstrip}>Cancel</button>
                  {:else if filmstripState === "error"}
                    <span title={filmstripError}>Filmstrip unavailable</span>
                    <button class="state-action" type="button" onclick={onRetryFilmstrip}>Retry</button>
                  {:else}
                    <span>No filmstrip yet</span>
                  {/if}
                </div>
              {/if}
              <div class="dim" style:width={`${percent(inPoint)}%`}></div>
              <div class="dim right" style:width={`${100 - percent(outPoint)}%`}></div>
              <span class="track-name">video</span>
            </div>
          {/if}

          {#if hasAudio}
            <div class="track audio" class:audio-only={!hasVideo}>
              {#if waveformState === "ready" && peaks}
                <Waveform {peaks} />
              {:else}
                <div class="track-state">
                  {#if waveformState === "loading"}
                    <span>Reading audio…</span>
                    {#if waveformProgress !== null}
                      <span class="progress">{progressLabel(waveformProgress)}</span>
                    {/if}
                    <button class="state-action" type="button" onclick={onCancelWaveform}>Cancel</button>
                  {:else if waveformState === "error"}
                    <span title={waveformError}>Waveform unavailable</span>
                    <button class="state-action" type="button" onclick={onRetryWaveform}>Retry</button>
                  {:else}
                    <span>No waveform yet</span>
                  {/if}
                </div>
              {/if}
              <div class="dim" style:width={`${percent(inPoint)}%`}></div>
              <div class="dim right" style:width={`${100 - percent(outPoint)}%`}></div>
              <span class="track-name">audio</span>
            </div>
          {/if}

          <div class="selection-frame" style:left={`${percent(inPoint)}%`} style:width={`${percent(outPoint) - percent(inPoint)}%`}></div>

          <button
            class="handle in"
            class:dragging={drag === "in"}
            type="button"
            data-handle="in"
            style:left={`${percent(inPoint)}%`}
            aria-label="In point"
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={inPoint}
            role="slider"
            tabindex="0"
            title={`In ${formatTimecode(inPoint)}`}
            onpointerdown={startDrag}
            onkeydown={(event) => adjustHandle(event, "in")}
          ></button>
          <button
            class="handle out"
            class:dragging={drag === "out"}
            type="button"
            data-handle="out"
            style:left={`${percent(outPoint)}%`}
            aria-label="Out point"
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={outPoint}
            role="slider"
            tabindex="0"
            title={`Out ${formatTimecode(outPoint)}`}
            onpointerdown={startDrag}
            onkeydown={(event) => adjustHandle(event, "out")}
          ></button>

          <div class="playhead" style:left={`${percent(playhead)}%`} class:playing>
            <span class="playhead-cap"></span>
          </div>
        </div>
      </div>
    </div>

    <div class="tl-foot">
      <span>In <b>{formatTimecode(inPoint)}</b></span>
      <span>Out <b>{formatTimecode(outPoint)}</b></span>
      <span>Duration <b>{formatTimecode(Math.max(0, outPoint - inPoint))}</b></span>
      <span class="spacer"></span>
      <span class:snap-on={snap} class="snap-state">
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-snap" /></svg>
        {snap ? "Snap on" : "Snap off"}
      </span>
      <span class="hint">Drag the blue handles · I / O set points</span>
    </div>
  {/if}
</div>

<style>
  .timeline {
    flex: 0 0 clamp(236px, 31vh, 290px);
    min-height: 236px;
    display: flex;
    flex-direction: column;
    border-top: 1px solid var(--border-subtle);
    background: var(--media-timeline);
    color: var(--text-primary);
  }
  .tl-head {
    height: 38px;
    flex: none;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 10px 0 12px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .tl-title { font-size: var(--text-xs); font-weight: 500; white-space: nowrap; }
  .tl-sub { margin-left: 4px; font-size: var(--text-2xs); color: var(--text-secondary); white-space: nowrap; }
  .spacer { flex: 1; }
  .tl-tool {
    height: 26px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 0 7px;
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-2xs);
    cursor: pointer;
    white-space: nowrap;
  }
  .tl-tool:hover:not(:disabled) { background: var(--bg-subtle); color: var(--text-primary); }
  .tl-tool.on { color: var(--action-primary); }
  .tl-tool:disabled { opacity: 0.35; cursor: default; }
  .tl-tool .ico { width: 14px; height: 14px; }
  .zoom-label {
    min-width: 32px;
    margin-right: 2px;
    text-align: right;
    font-size: 9px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }
  .tl-body {
    flex: 1;
    min-height: 0;
    display: flex;
    padding: 8px 10px 0;
    overflow: hidden;
  }
  .gutter {
    width: 44px;
    flex: none;
    padding-top: 0;
    user-select: none;
  }
  .gutter-ruler { height: 24px; }
  .track-label {
    height: 68px;
    display: flex;
    align-items: center;
    gap: 4px;
    color: var(--text-secondary);
    font-size: 9px;
    font-variant-numeric: tabular-nums;
  }
  .track-label + .track-label { height: 62px; margin-top: 8px; }
  .track-label.only { height: 96px; margin-top: 8px; }
  .track-label b { font-weight: 500; color: var(--text-primary); }
  .track-label .ico { width: 12px; height: 12px; opacity: 0.7; }
  .tl-scroll {
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    padding-bottom: 4px;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }
  .tl-content {
    position: relative;
    min-width: 100%;
    outline: none;
    touch-action: none;
    cursor: crosshair;
  }
  .tl-content:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .scrub-surface {
    position: absolute;
    inset: 0;
    z-index: 1;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: crosshair;
    touch-action: none;
  }
  .scrub-surface:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .ruler {
    position: relative;
    height: 24px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--media-timeline);
    overflow: hidden;
  }
  .tick {
    position: absolute;
    top: 16px;
    width: 1px;
    height: 8px;
    background: var(--media-ruler);
    opacity: 0.55;
  }
  .tick-label {
    position: absolute;
    top: 2px;
    transform: translateX(-50%);
    padding: 0 2px;
    background: var(--media-timeline);
    font-size: 9px;
    line-height: 12px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .tick-label.first { transform: none; }
  .tick-label.last { transform: translateX(-100%); }
  .track {
    position: relative;
    margin-top: 8px;
    overflow: hidden;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: var(--media-track);
  }
  .track.video { height: 68px; }
  .track.audio { height: 62px; }
  .track.audio.audio-only { height: 96px; margin-top: 8px; }
  .filmstrip {
    position: absolute;
    inset: 0;
    background-size: 100% 100%;
    background-repeat: no-repeat;
    opacity: 0.94;
  }
  .filmstrip::after {
    content: "";
    position: absolute;
    inset: 0;
    background: repeating-linear-gradient(90deg, transparent 0, transparent calc(16.667% - 1px), rgb(0 0 0 / 30%) calc(16.667% - 1px), rgb(0 0 0 / 30%) 16.667%);
    pointer-events: none;
  }
  .track.audio :global(.waveform) { padding: 5px 0; }
  .track-state {
    position: absolute;
    inset: 0;
    z-index: 3;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 0 10px;
    color: var(--text-secondary);
    font-size: var(--text-2xs);
    text-align: center;
  }
  .track-state .progress { color: var(--text-primary); font-variant-numeric: tabular-nums; }
  .state-action {
    padding: 0;
    border: 0;
    background: none;
    color: var(--action-primary);
    font: inherit;
    font-size: var(--text-2xs);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .track-name {
    position: absolute;
    left: 6px;
    top: 4px;
    z-index: 3;
    padding: 1px 4px;
    border-radius: 2px;
    background: rgb(8 11 13 / 58%);
    color: #d7dde1;
    font-size: 8px;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    pointer-events: none;
  }
  .dim {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 2;
    background: var(--media-dim);
    pointer-events: none;
  }
  .dim.right { left: auto; right: 0; }
  .selection-frame {
    position: absolute;
    top: 24px;
    bottom: 0;
    z-index: 4;
    border-left: 1px solid var(--media-selection-border);
    border-right: 1px solid var(--media-selection-border);
    background: var(--media-selection);
    pointer-events: none;
  }
  .handle {
    position: absolute;
    top: 24px;
    bottom: 0;
    z-index: 6;
    width: 8px;
    padding: 0;
    border: 0;
    border-radius: 2px;
    background: var(--media-handle);
    transform: translateX(-50%);
    cursor: ew-resize;
    touch-action: none;
  }
  .handle::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 3px;
    width: 2px;
    height: 18px;
    margin-top: -9px;
    border-radius: 1px;
    background: rgb(9 13 16 / 45%);
  }
  .handle:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .handle.dragging { box-shadow: 0 0 0 3px var(--media-selection-border); }
  .playhead {
    position: absolute;
    top: 0;
    bottom: 0;
    z-index: 8;
    width: 1px;
    background: var(--media-playhead);
    pointer-events: none;
  }
  .playhead-cap {
    position: absolute;
    top: 0;
    left: -4px;
    width: 9px;
    height: 7px;
    background: var(--media-playhead);
    clip-path: polygon(0 0, 100% 0, 50% 100%);
  }
  .playhead.playing { box-shadow: 0 0 0 1px rgb(0 0 0 / 12%); }
  .tl-foot {
    height: 30px;
    flex: none;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 12px;
    border-top: 1px solid var(--border-subtle);
    font-size: 9px;
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .tl-foot b { font-weight: 500; color: var(--text-primary); font-variant-numeric: tabular-nums; }
  .tl-foot .spacer { flex: 1; }
  .snap-state { display: inline-flex; align-items: center; gap: 4px; }
  .snap-state .ico { width: 12px; height: 12px; }
  .snap-state.snap-on { color: var(--action-primary); }
  .hint { opacity: 0.8; overflow: hidden; text-overflow: ellipsis; }
  .timeline.audio-only {
    flex-basis: clamp(196px, 24vh, 230px);
    min-height: 196px;
  }
  .tl-empty {
    flex: 1;
    display: grid;
    place-items: center;
    padding: 24px;
    color: var(--text-secondary);
    font-size: var(--text-sm);
  }
  @media (max-width: 1100px) {
    .hint { display: none; }
  }
</style>
