<script lang="ts">
  import { ACTIONS, copyName, undoLabel } from "../../vocabulary.ts";
  import { onDestroy, onMount, tick } from "svelte";
  import MediaTimeline from "./MediaTimeline.svelte";
  import MediaInspector from "./MediaInspector.svelte";
  import MediaCropOverlay from "./MediaCropOverlay.svelte";
  import Waveform from "./Waveform.svelte";
  import {
    clamp,
    extensionForFormat,
    fileStem,
    formatBytes,
    formatLabel,
    formatTimecode,
    frameDuration,
    snapToFrame,
    type CropRect,
    type HistoryEntry,
    type MediaEdit,
    type MediaInfo,
    type MediaStatus,
    type MediaTool,
    type Peak,
    type SessionSnapshot,
    type TrimQuality,
    type TrimResult,
    type TrimSettings,
  } from "../../media/media";
  import type {
    MediaArtifact,
    MediaDoc,
    MediaHost,
    MediaSnapshot,
    MediaTrimRequest,
  } from "./contracts";
  import type { WorkspaceMenuItem } from "../contracts";

  type Version = {
    ref: string;
    ext: string;
    info: MediaInfo;
    bytes: number;
    label: string;
    peaks: Peak[] | null;
    filmstripUrl: string;
    filmstripFrames: number;
    previewUrl: string;
    previewKind: "direct" | "proxy";
    proxyRef: string | null;
    proxyUrl: string | null;
  };

  export let doc: MediaDoc;
  export let host: MediaHost;
  export let onNotify: (message: string) => void = () => {};
  export let onStatus: (status: MediaStatus) => void = () => {};
  export let onHistoryState: (state: { canUndo: boolean; canRedo: boolean; undo?: string | null; redo?: string | null }) => void = () => {};

  function computeFrameSize(
    media: MediaInfo | null,
    availableWidth: number,
    availableHeight: number,
    scale: "fit" | "actual",
  ): { width: number; height: number } {
    if (!media?.video || media.width <= 0 || media.height <= 0) {
      return { width: 0, height: 0 };
    }
    if (scale === "actual") {
      return { width: media.width, height: media.height };
    }
    if (availableWidth < 1 || availableHeight < 1) {
      return { width: 0, height: 0 };
    }
    const factor = Math.min(
      availableWidth / media.width,
      availableHeight / media.height,
    );
    return {
      width: Math.max(1, Math.floor(media.width * factor)),
      height: Math.max(1, Math.floor(media.height * factor)),
    };
  }

  let versions: Version[] = [];
  let versionIndex = 0;
  let currentVersion: Version | null = null;

  let info: MediaInfo | null = null;
  let infoError = "";
  let loading = true;

  let previewUrl = "";
  let previewKind: "direct" | "proxy" = "direct";
  let previewError = "";
  let proxyState: "idle" | "loading" | "ready" | "error" = "idle";
  let proxyError = "";
  let proxyProgress: number | null = null;
  let proxyArtifact: MediaArtifact | null = null;
  let directProxyTried = false;
  let proxyAbort: AbortController | null = null;

  let peaks: Peak[] | null = null;
  let waveformState: "idle" | "loading" | "ready" | "error" = "idle";
  let waveformError = "";
  let waveformProgress: number | null = null;
  let waveformAbort: AbortController | null = null;

  let filmstripUrl = "";
  let filmstripState: "idle" | "loading" | "ready" | "error" = "idle";
  let filmstripError = "";
  let filmstripProgress: number | null = null;
  let filmstripAbort: AbortController | null = null;

  let duration = 0;
  let inPoint = 0;
  let outPoint = 0;
  let playhead = 0;
  let zoom = 1;
  let snap = true;
  let loop = true;
  let muted = false;
  let playing = false;
  let previewScale: "fit" | "actual" = "fit";

  let activeTool: MediaTool = "trim";
  let inspectorOpen = true;
  let rootSection: HTMLElement | undefined;
  let railEl: HTMLElement | undefined;
  let playButton: HTMLButtonElement | undefined;
  let initialFocusDone = false;
  // Same number as COMPACT_MAX in workspaces/layout.ts: at this window width and below the
  // inspector overlays the preview as a drawer or sheet (docs/VISUAL_AUDIT.md 2.3).
  const COMPACT_WIDTH = 960;
  const overlaysInspector = () => (rootSection?.clientWidth ?? Infinity) <= COMPACT_WIDTH;
  let cropRect: CropRect = { x: 0, y: 0, width: 1, height: 1 };
  let cropAspect: number | null = null;
  let resizeMode: "pixels" | "percent" = "pixels";
  let resizeWidth = 0;
  let resizeHeight = 0;
  let resizePercent = 100;
  let resizePreserve = true;
  let resizeAllowUpscale = false;
  let rotateQuarterTurns = 1;
  let rotateFlipH = false;
  let rotateFlipV = false;
  let speedFactor = 2;
  let compressQuality: TrimQuality = "balanced";
  let compressMaxHeight: "source" | "1080" | "720" | "480" = "source";
  let compressAudioBitrate = 160;
  let editBusy = false;
  let editProgress: number | null = null;
  let editError = "";
  let editAbort: AbortController | null = null;
  let lastCompress: { before: number; after: number } | null = null;
  let settings: TrimSettings = {
    mode: "accurate",
    format: "mp4",
    height: "source",
    quality: "balanced",
    audio: "aac",
  };

  let exportBusy = false;
  let exportProgress: number | null = null;
  let exportError = "";
  let exportAbort: AbortController | null = null;
  let lastExport: TrimResult | null = null;
  let actionBusy = false;
  let actionError = "";

  let history: HistoryEntry[] = [];
  let undoStack: SessionSnapshot[] = [];
  let redoStack: SessionSnapshot[] = [];
  let rangeDragStart: SessionSnapshot | null = null;
  let historyId = 1;

  let activeControllers = new Set<AbortController>();
  let mediaEl: HTMLMediaElement | undefined;
  let previewEl: HTMLDivElement | undefined;
  let stageInner: HTMLDivElement | undefined;
  let stageObserver: ResizeObserver | undefined;
  let stageInnerWidth = 0;
  let stageInnerHeight = 0;
  let rafId = 0;

  $: sourceExtension = (doc.ext || doc.name.split(".").pop() || "").toLowerCase();
  $: currentVersion = versions[versionIndex] ?? null;
  $: info = currentVersion?.info ?? null;
  $: workingRef = currentVersion?.ref ?? "";
  $: workingExtension = currentVersion?.ext ?? sourceExtension;
  $: currentBytes = currentVersion?.bytes ?? info?.bytes ?? 0;
  $: workingCopyCount = Math.max(0, versions.length - 1);
  $: workingCacheBytes = versions.slice(1).reduce((total, item) => total + item.bytes, 0);
  $: isVideo = info?.video ?? false;
  $: isAudio = info?.audio ?? false;
  $: audioFacts = [
    info?.audioCodec?.toUpperCase() ?? "",
    info?.audioRate ? `${(info.audioRate / 1000).toFixed(1)} kHz` : "",
    channelsLabel(info?.audioChannels),
  ].filter(Boolean);
  $: minimumRange = Math.max(frameDuration(info?.fps ?? 0), 0.01);
  $: editProgressDisplay = editProgress;
  $: if (mediaEl) mediaEl.muted = muted;
  $: onHistoryState({ canUndo: undoStack.length > 0, canRedo: redoStack.length > 0, undo: undoStack.at(-1)?.label ?? null, redo: redoStack.at(-1)?.label ?? null });
  // The window footer owns file facts and live state (docs/VISUAL_AUDIT.md 2.6): this is
  // the one place that says "Original untouched" and shows the selection.
  $: onStatus({
    size: formatBytes(currentBytes),
    duration: formatTimecode(duration),
    selection: formatTimecode(Math.max(0, outPoint - inPoint)),
    zoom: Math.round(zoom * 100),
    saved:
      versionIndex > 0
        ? `${versionIndex} edit${versionIndex === 1 ? "" : "s"}, original untouched`
        : "Original untouched",
    mode:
      versionIndex > 0
        ? "Working copy"
        : previewKind === "proxy"
          ? "Proxy preview"
          : "Original preview",
    dimensions: info?.video && info.width ? `${info.width} × ${info.height}` : "",
    hasRange,
    proxy: previewKind === "proxy",
  });

  $: if (stageInner && !stageObserver) {
    stageObserver = new ResizeObserver((entries) => {
      stageInnerWidth = entries[0]?.contentRect.width ?? stageInner?.clientWidth ?? 0;
      stageInnerHeight = entries[0]?.contentRect.height ?? stageInner?.clientHeight ?? 0;
    });
    stageObserver.observe(stageInner);
    stageInnerWidth = stageInner.clientWidth;
    stageInnerHeight = stageInner.clientHeight;
  }

  $: frameSize = computeFrameSize(info, stageInnerWidth, stageInnerHeight, previewScale);

  // Initial focus lands on Play once the preview can play (2.21), unless the person has
  // already moved focus somewhere else.
  $: if (previewUrl && playButton && !initialFocusDone) void focusPlayInitially();

  async function focusPlayInitially() {
    initialFocusDone = true;
    await tick();
    const active = document.activeElement;
    const untouched =
      !active || active === document.body || (rootSection ? active === rootSection || active.contains(rootSection) : false);
    if (untouched) playButton?.focus({ preventScroll: true });
  }

  let destroyed = false;

  onMount(() => {
    // Docked by default; never open over the preview on a narrow window.
    inspectorOpen = !overlaysInspector();
    void start();
    return () => {
      destroyed = true;
      stopRaf();
      try {
        mediaEl?.pause();
      } catch {
        // Nothing to pause.
      }
      void cleanupSession();
    };
  });

  onDestroy(() => {
    destroyed = true;
    stopRaf();
    stageObserver?.disconnect();
  });

  async function start() {
    await loadInfo();
  }

  function channelsLabel(channels: number | null | undefined): string {
    if (!channels) return "";
    return channels === 1 ? "Mono" : channels === 2 ? "Stereo" : `${channels} channels`;
  }

  function snapshotVersion(snapshot: MediaSnapshot, label: string): Version {
    return {
      ref: snapshot.ref,
      ext: snapshot.ext,
      info: snapshot.info,
      bytes: snapshot.bytes,
      label,
      peaks: null,
      filmstripUrl: "",
      filmstripFrames: 0,
      previewUrl: snapshot.previewUrl,
      previewKind: snapshot.previewKind,
      proxyRef: null,
      proxyUrl: null,
    };
  }

  async function loadInfo() {
    loading = true;
    infoError = "";
    try {
      const opened = await host.open();
      const data = opened.info;
      const original = snapshotVersion(opened, "Original");
      versions = [original];
      versionIndex = 0;
      duration = Number.isFinite(data.duration) ? Math.max(0, data.duration) : 0;
      inPoint = 0;
      outPoint = duration;
      playhead = 0;
      cropRect = { x: 0, y: 0, width: 1, height: 1 };
      cropAspect = null;
      resizeWidth = data.width;
      resizeHeight = data.height;
      resizePercent = 100;
      compressMaxHeight = "source";
      settings = {
        mode: "accurate",
        format: defaultExportFormat(data),
        height: "source",
        quality: "balanced",
        audio: data.audio ? "aac" : "remove",
      };
      previewKind = opened.previewKind;
      previewUrl = opened.previewUrl;
      proxyState = "idle";
      recordingHistory(`Opened · ${formatTimecode(duration)}`);
      await tick();
      if (opened.previewKind === "proxy" && !opened.previewUrl) void loadProxy();
      if (data.audio && duration > 0) void loadWaveform();
      if (data.video && duration > 0) void loadFilmstrip();
    } catch (error) {
      infoError = errorMessage(error, "The media details could not be read.");
    } finally {
      loading = false;
    }
  }

  function updateVersion(index: number, patch: Partial<Version>) {
    versions = versions.map((version, position) =>
      position === index ? { ...version, ...patch } : version,
    );
  }

  function restoreVersion(index: number, keepRange = false) {
    const version = versions[index];
    if (!version) return;
    try {
      mediaEl?.pause();
    } catch {
      // Nothing to pause.
    }
    proxyAbort?.abort();
    waveformAbort?.abort();
    filmstripAbort?.abort();
    versionIndex = index;
    duration = version.info.duration;
    if (keepRange) {
      inPoint = clamp(inPoint, 0, duration);
      outPoint = clamp(outPoint, 0, duration);
      playhead = clamp(playhead, 0, duration);
    } else {
      inPoint = 0;
      outPoint = duration;
      playhead = 0;
    }
    previewKind = version.previewKind;
    previewError = "";
    proxyError = "";
    editError = "";
    proxyArtifact = null;
    directProxyTried = false;
    proxyState = version.previewKind === "proxy" && version.proxyUrl ? "ready" : "idle";
    previewUrl =
      version.previewKind === "proxy"
        ? version.proxyUrl ?? ""
        : version.previewUrl;
    peaks = version.peaks;
    waveformState = version.peaks
      ? "ready"
      : version.info.audio
        ? "idle"
        : "ready";
    waveformError = "";
    waveformProgress = null;
    filmstripUrl = version.filmstripUrl;
    filmstripState = version.filmstripUrl
      ? "ready"
      : version.info.video
        ? "idle"
        : "ready";
    filmstripError = "";
    filmstripProgress = null;
    resizeWidth = version.info.width;
    resizeHeight = version.info.height;
    cropRect = { x: 0, y: 0, width: 1, height: 1 };
    if (version.info.audio && !version.peaks) void loadWaveform(index);
    if (version.info.video && !version.filmstripUrl) void loadFilmstrip(index);
    if (version.previewKind === "proxy" && !version.proxyUrl) void loadProxy(true, index);
  }

  function beginOperation(): AbortController {
    const controller = new AbortController();
    activeControllers.add(controller);
    return controller;
  }

  function endOperation(controller: AbortController) {
    activeControllers.delete(controller);
  }

  async function loadProxy(force = false, index = versionIndex) {
    if (proxyState === "loading" && !force) return;
    const version = versions[index];
    if (!version) return;
    if (index === versionIndex) {
      proxyState = "loading";
      proxyError = "";
      previewError = "";
      proxyProgress = 0;
    }
    const controller = beginOperation();
    proxyAbort = controller;
    try {
      const result = await host.proxy(version.ref, {
        signal: controller.signal,
        onProgress: (percent) => {
          if (proxyAbort === controller) proxyProgress = percent;
        },
      });
      if (proxyAbort !== controller) return;
      if (versions[index]?.ref !== version.ref) return;
      updateVersion(index, {
        proxyRef: result.ref,
        proxyUrl: result.url,
        previewKind: "proxy",
      });
      if (index !== versionIndex) return;
      proxyArtifact = result;
      previewKind = "proxy";
      previewUrl = result.url;
      proxyState = "ready";
      await tick();
      try {
        if (mediaEl) mediaEl.currentTime = clamp(playhead, 0, duration || playhead);
      } catch {
        // The proxy can start at zero if the seek fails.
      }
    } catch (error) {
      if (proxyAbort !== controller) return;
      if (index !== versionIndex) return;
      proxyState = "error";
      proxyError = isCanceled(error)
        ? "Canceled."
        : errorMessage(error, "A preview could not be built for this codec.");
    } finally {
      endOperation(controller);
      if (proxyAbort === controller) {
        proxyAbort = null;
        proxyProgress = null;
      }
    }
  }

  async function loadWaveform(index = versionIndex) {
    const version = versions[index];
    if (!version?.info.audio) return;
    if (index === versionIndex) {
      waveformState = "loading";
      waveformError = "";
      waveformProgress = 0;
    }
    const controller = beginOperation();
    waveformAbort = controller;
    try {
      const result = await host.waveform(version.ref, {
        signal: controller.signal,
        onProgress: (percent) => {
          if (waveformAbort === controller) waveformProgress = percent;
        },
      });
      if (waveformAbort !== controller) return;
      if (versions[index]?.ref !== version.ref) return;
      updateVersion(index, { peaks: result.peaks });
      if (index !== versionIndex) return;
      peaks = result.peaks;
      waveformState = "ready";
    } catch (error) {
      if (waveformAbort !== controller) return;
      if (index !== versionIndex) return;
      waveformState = "error";
      waveformError = isCanceled(error)
        ? "Canceled."
        : errorMessage(error, "The audio waveform could not be read.");
    } finally {
      endOperation(controller);
      if (waveformAbort === controller) {
        waveformAbort = null;
        waveformProgress = null;
      }
    }
  }

  async function loadFilmstrip(index = versionIndex) {
    const version = versions[index];
    if (!version?.info.video) return;
    if (index === versionIndex) {
      filmstripState = "loading";
      filmstripError = "";
      filmstripProgress = 0;
    }
    const controller = beginOperation();
    filmstripAbort = controller;
    try {
      const result = await host.filmstrip(version.ref, {
        signal: controller.signal,
        onProgress: (percent) => {
          if (filmstripAbort === controller) filmstripProgress = percent;
        },
      });
      if (filmstripAbort !== controller) return;
      if (versions[index]?.ref !== version.ref) return;
      updateVersion(index, {
        filmstripUrl: result.url,
        filmstripFrames: result.frames,
      });
      if (index !== versionIndex) return;
      filmstripUrl = result.url;
      filmstripState = "ready";
    } catch (error) {
      if (filmstripAbort !== controller) return;
      if (index !== versionIndex) return;
      filmstripState = "error";
      filmstripError = isCanceled(error)
        ? "Canceled."
        : errorMessage(error, "The filmstrip could not be built.");
    } finally {
      endOperation(controller);
      if (filmstripAbort === controller) {
        filmstripAbort = null;
        filmstripProgress = null;
      }
    }
  }

  function labelForEdit(edit: MediaEdit, result: MediaSnapshot): string {
    switch (edit.kind) {
      case "crop":
        return `Cropped to ${result.info.width} × ${result.info.height}`;
      case "resize":
        return `Resized to ${result.info.width} × ${result.info.height}`;
      case "rotate":
        return `Rotated to ${result.info.width} × ${result.info.height}`;
      case "speed":
        return `Speed ${edit.factor}× · ${formatTimecode(result.info.duration)}`;
      case "compress":
        return `Compressed to ${formatBytes(result.bytes)}`;
      case "removeAudio":
        return "Removed audio";
    }
  }

  /** What Undo says for an edit: "Undo Crop". */
  function undoNameFor(edit: MediaEdit): string {
    switch (edit.kind) {
      case "crop": return "Crop";
      case "resize": return "Resize";
      case "rotate": return "Rotate";
      case "speed": return "Speed";
      case "compress": return "Compress";
      case "removeAudio": return "Remove Audio";
    }
  }

  // The In/Out range, when it is narrower than the whole file; extracts use it.
  $: hasRange = duration > 0 && (inPoint > 0.01 || outPoint < duration - 0.01);
  $: rangeOptions = hasRange ? { range: { start: Math.max(0, inPoint), end: Math.min(duration, outPoint) } } : {};

  /** Export defaults to the source's own format when it can be written. */
  function defaultExportFormat(data: MediaInfo): TrimSettings["format"] {
    const ext = (doc.ext || "").toLowerCase();
    const writable = data.video ? ["mp4", "mov", "webm"] : ["m4a", "mp3", "wav"];
    if (writable.includes(ext)) return ext as TrimSettings["format"];
    return data.video ? "mp4" : "m4a";
  }

  async function applyEdit(edit: MediaEdit) {
    const version = versions[versionIndex];
    if (!version || editBusy || exportBusy || actionBusy) return;
    const previous = {
      versionIndex,
      inPoint,
      outPoint,
    };
    const previousDuration = duration;
    const previousBytes = version.bytes;
    const previousPlayhead = playhead;
    editBusy = true;
    editError = "";
    const controller = beginOperation();
    editAbort = controller;
    editProgress = 0;
    try {
      const result = await host.applyEdit(version.ref, edit, {
        signal: controller.signal,
        onProgress: (percent) => {
          if (editAbort === controller) editProgress = percent;
        },
      });
      if (editAbort !== controller) return;
      versions = versions.slice(0, versionIndex + 1);
      const next = snapshotVersion(result, labelForEdit(edit, result));
      versions = [...versions, next];
      versionIndex = versions.length - 1;
      pushUndo(previous, undoNameFor(edit));
      redoStack = [];
      restoreVersion(versionIndex, true);
      duration = result.info.duration;
      if (edit.kind === "speed" && previousDuration > 0) {
        const scale = result.info.duration / previousDuration;
        inPoint = clamp(previous.inPoint * scale, 0, duration);
        outPoint = clamp(previous.outPoint * scale, 0, duration);
        playhead = clamp(previousPlayhead * scale, 0, duration);
      } else {
        inPoint = clamp(previous.inPoint, 0, duration);
        outPoint = clamp(previous.outPoint, 0, duration);
        playhead = clamp(previousPlayhead, 0, duration);
      }
      if (edit.kind === "compress") {
        lastCompress = { before: previousBytes, after: result.bytes };
      }
      recordingHistory(next.label);
      onNotify(`${next.label}. The original is untouched.`);
    } catch (error) {
      if (editAbort !== controller) return;
      editError = isCanceled(error)
        ? "Canceled."
        : errorMessage(error, "The edit could not be applied.");
      if (!isCanceled(error)) onNotify(editError);
    } finally {
      endOperation(controller);
      if (editAbort === controller) {
        editAbort = null;
        editProgress = null;
      }
      editBusy = false;
    }
  }

  function cancelEdit() {
    editAbort?.abort();
  }

  function resetToOriginal() {
    if (editBusy || exportBusy || actionBusy) return;
    if (versionIndex === 0) return;
    pushUndo({ versionIndex, inPoint, outPoint }, "Revert");
    redoStack = [];
    restoreVersion(0);
    lastCompress = null;
    recordingHistory(ACTIONS.revert);
    onNotify("Back to the original. Undo brings your edits back.");
  }

  async function cleanupSession() {
    for (const controller of activeControllers) controller.abort();
    activeControllers.clear();
    await host.dispose();
  }

  function isCanceled(error: unknown): boolean {
    const message =
      typeof error === "string"
        ? error
        : error instanceof Error
          ? error.message
          : "";
    const lower = message.toLowerCase();
    return lower.includes("cancel") || lower.includes("abort");
  }

  function errorMessage(error: unknown, fallback: string): string {
    if (typeof error === "string") return error;
    if (error instanceof Error && error.message) return error.message;
    return fallback;
  }

  function cancelProxyJob() {
    proxyAbort?.abort();
  }

  function cancelWaveformJob() {
    waveformAbort?.abort();
  }

  function cancelFilmstripJob() {
    filmstripAbort?.abort();
  }

  function handleMediaError() {
    if (!previewUrl) return;
    if (previewKind === "direct" && !directProxyTried) {
      directProxyTried = true;
      proxyState = "idle";
      previewKind = "proxy";
      previewUrl = "";
      previewError = "";
      void loadProxy(true);
      return;
    }
    previewError =
      "This codec could not be played in the local preview.";
  }

  function handleLoadedMetadata() {
    if (!mediaEl) return;
    const mediaDuration = Number.isFinite(mediaEl.duration) ? mediaEl.duration : 0;
    const video = mediaEl instanceof HTMLVideoElement ? mediaEl : null;
    if (duration <= 0 && mediaDuration > 0) {
      duration = mediaDuration;
      inPoint = 0;
      outPoint = mediaDuration;
      playhead = 0;
    }
    if (
      info &&
      (!info.duration || !info.width || !info.height) &&
      currentVersion
    ) {
      updateVersion(versionIndex, {
        info: {
          ...currentVersion.info,
          duration:
            currentVersion.info.duration > 0
              ? currentVersion.info.duration
              : mediaDuration,
          width:
            currentVersion.info.width > 0
              ? currentVersion.info.width
              : video?.videoWidth ?? 0,
          height:
            currentVersion.info.height > 0
              ? currentVersion.info.height
              : video?.videoHeight ?? 0,
        },
      });
    }
    if (waveformState === "idle" && info?.audio && duration > 0) {
      void loadWaveform();
    }
    if (filmstripState === "idle" && info?.video && duration > 0) {
      void loadFilmstrip();
    }
    if (Math.abs(mediaEl.currentTime - playhead) > 0.2) {
      try {
        mediaEl.currentTime = playhead;
      } catch {
        // Keep the current position.
      }
    }
  }

  function handleTimeUpdate() {
    if (!mediaEl) return;
    const time = mediaEl.currentTime;
    if (Math.abs(time - playhead) > 0.015) playhead = time;
  }

  function handlePlay() {
    playing = true;
    startRaf();
  }

  function handlePause() {
    playing = false;
    stopRaf();
  }

  function handleEnded() {
    if (loop && outPoint > inPoint) {
      seekTo(inPoint);
      void mediaEl?.play().catch(() => {});
    } else {
      playing = false;
      stopRaf();
    }
  }

  function startRaf() {
    stopRaf();
    const tickPlayhead = () => {
      if (!mediaEl || mediaEl.paused) return;
      const time = mediaEl.currentTime;
      if (Math.abs(time - playhead) > 0.015) playhead = time;
      if (loop && outPoint > inPoint + 0.01 && time >= outPoint - 0.01) {
        try {
          mediaEl.currentTime = inPoint;
          playhead = inPoint;
        } catch {
          // Stop if the seek fails.
        }
      }
      rafId = requestAnimationFrame(tickPlayhead);
    };
    rafId = requestAnimationFrame(tickPlayhead);
  }

  function stopRaf() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function togglePlay() {
    if (!mediaEl || !previewUrl) return;
    if (mediaEl.paused) {
      if (loop && (playhead >= outPoint || playhead < inPoint)) seekTo(inPoint);
      void mediaEl.play().catch(() => {
        onNotify("The preview could not start playing.");
      });
    } else {
      mediaEl.pause();
    }
  }

  function seekTo(time: number) {
    const next = clamp(time, 0, duration || 0);
    playhead = next;
    if (mediaEl) {
      try {
        mediaEl.currentTime = next;
      } catch {
        // The media element may not be ready yet.
      }
    }
  }

  function stepFrame(direction: -1 | 1) {
    seekTo(playhead + direction * frameDuration(info?.fps ?? 0));
  }

  function toggleMute() {
    muted = !muted;
  }

  function toggleLoop() {
    loop = !loop;
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await previewEl?.requestFullscreen();
      }
    } catch {
      onNotify("Fullscreen preview is not available here.");
    }
  }

  function recordingHistory(label: string) {
    history = [...history, { id: historyId++, label }];
  }

  function pushUndo(snapshot: SessionSnapshot, label = "Trim Range") {
    undoStack = [...undoStack, { ...snapshot, label }];
    redoStack = [];
  }

  function normalizeRange(value: number): number {
    const snapped = snap ? snapToFrame(value, info?.fps ?? 0) : value;
    return clamp(snapped, 0, duration || 0);
  }

  function previewIn(value: number) {
    if (!rangeDragStart) rangeDragStart = { versionIndex, inPoint, outPoint };
    const next = clamp(normalizeRange(value), 0, Math.max(0, outPoint - minimumRange));
    inPoint = next;
    seekTo(next);
  }

  function commitIn(value: number) {
    const previous = rangeDragStart ?? { versionIndex, inPoint, outPoint };
    const next = clamp(normalizeRange(value), 0, Math.max(0, outPoint - minimumRange));
    inPoint = next;
    rangeDragStart = null;
    if (Math.abs(previous.inPoint - next) > 1e-6) {
      pushUndo(previous);
      recordingHistory(`In ${formatTimecode(next)}`);
    }
    seekTo(next);
  }

  function previewOut(value: number) {
    if (!rangeDragStart) rangeDragStart = { versionIndex, inPoint, outPoint };
    const next = clamp(normalizeRange(value), Math.min(duration, inPoint + minimumRange), duration);
    outPoint = next;
    seekTo(next);
  }

  function commitOut(value: number) {
    const previous = rangeDragStart ?? { versionIndex, inPoint, outPoint };
    const next = clamp(normalizeRange(value), Math.min(duration, inPoint + minimumRange), duration);
    outPoint = next;
    rangeDragStart = null;
    if (Math.abs(previous.outPoint - next) > 1e-6) {
      pushUndo(previous);
      recordingHistory(`Out ${formatTimecode(next)}`);
    }
    seekTo(next);
  }

  function handleRange(which: "in" | "out", value: number, commit: boolean) {
    if (which === "in") {
      if (commit) commitIn(value);
      else previewIn(value);
    } else if (commit) {
      commitOut(value);
    } else {
      previewOut(value);
    }
  }

  function resetRange() {
    if (duration <= 0) return;
    const previous = { versionIndex, inPoint, outPoint };
    if (Math.abs(inPoint) < 1e-6 && Math.abs(outPoint - duration) < 1e-6) return;
    pushUndo(previous);
    inPoint = 0;
    outPoint = duration;
    playhead = clamp(playhead, 0, duration);
    recordingHistory("Reset range");
  }

  function updateSettings(patch: Partial<TrimSettings>) {
    settings = { ...settings, ...patch };
  }

  function selectTool(tool: MediaTool) {
    activeTool = tool;
    const wasOpen = inspectorOpen;
    inspectorOpen = true;
    actionError = "";
    // Over the preview (drawer or sheet), focus moves into the panel.
    if (!wasOpen && overlaysInspector()) {
      void tick().then(() =>
        rootSection
          ?.querySelector<HTMLElement>(".inspector :is(button, input, select):not(:disabled):not(.panel-close)")
          ?.focus(),
      );
    }
    if (tool === "crop") {
      try {
        mediaEl?.pause();
      } catch {
        // Nothing to pause.
      }
    }
  }

  function closeInspector() {
    const overlaid = overlaysInspector();
    inspectorOpen = false;
    // Focus goes back to the tool that opened the panel.
    if (overlaid) {
      void tick().then(() =>
        (railEl?.querySelector<HTMLElement>(".ws-rail-tool.active") ?? playButton)?.focus(),
      );
    }
  }

  function mediaMenu(event: MouseEvent) {
    if (!host.showMenu || !info) return;
    const target = event.target as HTMLElement;
    if (target.closest("input, select, textarea")) return;
    event.preventDefault();
    event.stopPropagation();
    const busy = editBusy || exportBusy || actionBusy;
    const fullRange = !hasRange;
    const items: WorkspaceMenuItem[] = [
      { label: playing ? "Pause" : "Play", icon: playing ? "pause" : "play", shortcut: "Space", disabled: !previewUrl, action: togglePlay },
      { label: muted ? "Unmute" : "Mute", shortcut: "M", action: toggleMute },
      // A checkmark in the icon column shows the state (docs/VISUAL_AUDIT.md 2.11 R4).
      { label: "Loop", icon: loop ? "check" : undefined, action: toggleLoop },
    ];
    if (isVideo) items.push({ label: "Full Screen", action: () => void toggleFullscreen() });
    items.push(
      { separator: true },
      { label: "Set In Point", shortcut: "I", disabled: duration <= 0, action: () => commitIn(playhead) },
      { label: "Set Out Point", shortcut: "O", disabled: duration <= 0, action: () => commitOut(playhead) },
      { label: "Reset Range", disabled: fullRange, action: resetRange },
      { separator: true },
      { label: ACTIONS.export, icon: "export", disabled: busy || duration <= 0, action: () => void exportTrim() },
    );
    if (isVideo) items.push({ label: "Save Frame…", disabled: busy, action: () => void extractFrame("png") });
    items.push({ label: ACTIONS.saveCopy, icon: "save", disabled: busy, action: () => void saveCopy() });
    host.showMenu(event.clientX, event.clientY, items);
  }

  function handleCropRect(next: CropRect) {
    cropRect = next;
  }

  function buildRequest(suggestedName: string): MediaTrimRequest {
    const format = settings.mode === "copy" ? "source" : settings.format;
    const height =
      settings.height === "source" ? null : Number(settings.height);
    return {
      source: workingRef,
      start: Math.max(0, inPoint),
      end: Math.min(duration, outPoint),
      mode: settings.mode,
      format,
      height,
      quality: settings.quality,
      audio:
        settings.mode === "copy"
          ? "keep"
          : info?.audio
            ? settings.audio
            : "remove",
      suggestedName,
    };
  }

  async function exportTrim() {
    if (!info || exportBusy || actionBusy || editBusy || duration <= 0) return;
    if (outPoint - inPoint <= 0.001) {
      exportError = "Choose a range longer than zero.";
      return;
    }
    const format = settings.mode === "copy" ? "source" : settings.format;
    const extension = extensionForFormat(format, workingExtension);
    if (!extension) {
      exportError = "The output extension could not be determined.";
      return;
    }
    exportError = "";
    exportBusy = true;
    const controller = beginOperation();
    exportAbort = controller;
    exportProgress = 0;
    try {
      const suggestedName =
        extension.toLowerCase() === (doc.ext || "").toLowerCase()
          ? copyName(doc.name)
          : `${fileStem(doc.name)}.${extension}`;
      const result = await host.trim(buildRequest(suggestedName), {
        signal: controller.signal,
        onProgress: (percent) => {
          if (exportAbort === controller) exportProgress = percent;
        },
      });
      if (exportAbort !== controller || !result) return;
      lastExport = {
        path: result.name,
        bytes: result.bytes,
        duration: result.duration,
        width: result.width,
        height: result.height,
      };
      const requested = outPoint - inPoint;
      const exportLabel =
        settings.mode === "copy" ? info.format : formatLabel(format);
      recordingHistory(
        `Exported ${exportLabel} · ${formatTimecode(result.duration)} · ${formatBytes(result.bytes)}`,
      );
      if (
        settings.mode === "copy" &&
        Math.abs(result.duration - requested) > 0.08
      ) {
        onNotify(
          `Wrote ${formatBytes(result.bytes)} at the nearest keyframes (${formatTimecode(result.duration)}). The original is untouched.`,
        );
      } else {
        onNotify(
          `Wrote ${formatBytes(result.bytes)} (${formatTimecode(result.duration)}). The original is untouched.`,
        );
      }
    } catch (error) {
      if (exportAbort !== controller) return;
      exportError = isCanceled(error)
        ? "Canceled."
        : errorMessage(error, "The trimmed copy could not be written.");
      if (!isCanceled(error)) onNotify(exportError);
    } finally {
      endOperation(controller);
      if (exportAbort === controller) {
        exportAbort = null;
        exportProgress = null;
      }
      exportBusy = false;
    }
  }

  async function extractFrame(format: "png" | "jpg" = "png") {
    if (actionBusy || exportBusy || editBusy) return;
    try {
      actionBusy = true;
      actionError = "";
      // Named by its time, so several frames from one clip don't collide.
      const stamp = formatTimecode(playhead).replaceAll(":", ".");
      const result = await host.extractFrame(
        workingRef,
        playhead,
        `${fileStem(doc.name)} ${stamp}.${format}`,
      );
      if (!result) return;
      recordingHistory(`Saved frame · ${formatTimecode(playhead)}`);
      onNotify(`Frame written (${formatBytes(result.bytes)}). The original is untouched.`);
    } catch (error) {
      actionError = errorMessage(error, "The frame could not be written.");
      onNotify(actionError);
    } finally {
      actionBusy = false;
    }
  }

  async function extractAudio(format: string) {
    if (actionBusy || exportBusy || editBusy) return;
    try {
      actionBusy = true;
      actionError = "";
      const result = await host.extractAudio(
        workingRef,
        format,
        `${fileStem(doc.name)}.${format}`,
        rangeOptions,
      );
      if (!result) return;
      recordingHistory(`Extracted ${format.toUpperCase()} audio${hasRange ? " · In to Out" : ""}`);
      onNotify(`Audio copy written (${formatBytes(result.bytes)}). The original is untouched.`);
    } catch (error) {
      actionError = errorMessage(error, "The audio track could not be written.");
      onNotify(actionError);
    } finally {
      actionBusy = false;
    }
  }

  async function makeGif() {
    if (actionBusy || exportBusy || editBusy) return;
    try {
      actionBusy = true;
      actionError = "";
      const result = await host.convert(
        workingRef,
        "gif",
        `${fileStem(doc.name)}.gif`,
        rangeOptions,
      );
      if (!result) return;
      recordingHistory(`Made a GIF${hasRange ? " · In to Out" : ""}`);
      onNotify(`Wrote a GIF (${formatBytes(result.bytes)}). The original is untouched.`);
    } catch (error) {
      actionError = errorMessage(error, "The GIF could not be written.");
      onNotify(actionError);
    } finally {
      actionBusy = false;
    }
  }

  async function saveCopy() {
    if (actionBusy || exportBusy || editBusy) return;
    try {
      actionBusy = true;
      actionError = "";
      const result = await host.saveCopy(
        workingRef,
        `${fileStem(doc.name)}-copy.${workingExtension || "media"}`,
      );
      if (!result) return;
      recordingHistory("Saved a copy");
      onNotify(`Saved a copy (${formatBytes(result.bytes)}). The original is untouched.`);
    } catch (error) {
      actionError = errorMessage(error, "The copy could not be written.");
      onNotify(actionError);
    } finally {
      actionBusy = false;
    }
  }

  export function undo(): void {
    // Kept as a named export for the shell and keyboard shortcuts.
    undoRange();
  }

  export function redo(): void {
    redoRange();
  }

  export function exportCopy(): void {
    void exportTrim();
  }

  /** Save a Copy…: an exact copy of the opened file. */
  export function saveCopyFile(): void {
    void saveCopy();
  }

  /** Revert to Original: back to the opened file; Undo brings the edits back. */
  export function revert(): void {
    resetToOriginal();
  }

  export function focusTrim(): void {
    selectTool("trim");
  }

  function undoRange() {
    if (editBusy || exportBusy || actionBusy) return;
    // Separate name avoids a self-reference inside the exported function.
    const previous = undoStack[undoStack.length - 1];
    if (!previous) return;
    redoStack = [...redoStack, { versionIndex, inPoint, outPoint, label: previous.label }];
    undoStack = undoStack.slice(0, -1);
    restoreVersion(previous.versionIndex, true);
    inPoint = previous.inPoint;
    outPoint = previous.outPoint;
    playhead = clamp(playhead, inPoint, outPoint);
    seekTo(playhead);
    lastCompress = null;
    recordingHistory(undoLabel("undo", previous.label));
  }

  function redoRange() {
    if (editBusy || exportBusy || actionBusy) return;
    const next = redoStack[redoStack.length - 1];
    if (!next) return;
    undoStack = [...undoStack, { versionIndex, inPoint, outPoint, label: next.label }];
    redoStack = redoStack.slice(0, -1);
    restoreVersion(next.versionIndex, true);
    inPoint = next.inPoint;
    outPoint = next.outPoint;
    playhead = clamp(playhead, inPoint, outPoint);
    seekTo(playhead);
    lastCompress = null;
    recordingHistory(undoLabel("redo", next.label));
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (target.closest("input, select, textarea")) return;
    // Play has initial focus (2.21), so the transport keys still work from there.
    if (target.closest("button") && !target.classList.contains("scrub-surface") && target !== playButton) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === " ") {
      event.preventDefault();
      togglePlay();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      stepFrame(event.key === "ArrowLeft" ? -1 : 1);
    } else if (event.key === "i" || event.key === "I") {
      event.preventDefault();
      commitIn(playhead);
    } else if (event.key === "o" || event.key === "O") {
      event.preventDefault();
      commitOut(playhead);
    } else if (event.key === "m" || event.key === "M") {
      toggleMute();
    }
  }}
/>

<section
  class="mediaworkspace"
  class:inspector-hidden={!inspectorOpen}
  aria-label="Media workspace"
  bind:this={rootSection}
>
  <!-- One rail spec (docs/VISUAL_AUDIT.md 2.5): tools only. File facts live in the window
       footer, Save a Copy… in the File menu, and Export… in the inspector. Tools that can
       never apply to this file are hidden rather than disabled. At narrow widths the rail
       becomes a strip of icon buttons (2.3). -->
  <aside class="media-rail side-rail ws-rail" data-narrow="strip" aria-label="Media tools" bind:this={railEl}>
    <h2 class="side-rail-heading">Edit</h2>
    <button class="side-rail-row ws-rail-tool" class:active={activeTool === "trim"} type="button" title="Trim" onclick={() => selectTool("trim")}>
      <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-scissors" /></svg><span class="ws-label">Trim</span>
    </button>
    {#if !info || info.video}
      <button class="side-rail-row ws-rail-tool" class:active={activeTool === "crop"} type="button" title="Crop" onclick={() => selectTool("crop")} disabled={!info}>
        <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-crop" /></svg><span class="ws-label">Crop</span>
      </button>
      <button class="side-rail-row ws-rail-tool" class:active={activeTool === "resize"} type="button" title="Resize" onclick={() => selectTool("resize")} disabled={!info}>
        <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-resize" /></svg><span class="ws-label">Resize</span>
      </button>
      <button class="side-rail-row ws-rail-tool" class:active={activeTool === "rotate"} type="button" title="Rotate" onclick={() => selectTool("rotate")} disabled={!info}>
        <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-rotate" /></svg><span class="ws-label">Rotate</span>
      </button>
    {/if}
    <button class="side-rail-row ws-rail-tool" class:active={activeTool === "speed"} type="button" title="Speed" onclick={() => selectTool("speed")}>
      <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-speed" /></svg><span class="ws-label">Speed</span>
    </button>
    <button class="side-rail-row ws-rail-tool" class:active={activeTool === "compress"} type="button" title="Compress" onclick={() => selectTool("compress")}>
      <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-compress" /></svg><span class="ws-label">Compress</span>
    </button>
    {#if !info || (info.video && info.audio)}
      <button class="side-rail-row ws-rail-tool" type="button" onclick={() => void applyEdit({ kind: "removeAudio" })}
        disabled={!info || editBusy || exportBusy || actionBusy}
        title="Remove Audio: the sound goes, the picture is kept as it is">
        <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-mute" /></svg><span class="ws-label">Remove Audio</span>
      </button>
    {/if}

    {#if !info || info.audio || info.video}
      <div class="ws-rail-sep" role="separator"></div>
      <h2 class="side-rail-heading">Extract</h2>
      {#if !info || info.audio}
        <button class="side-rail-row ws-rail-tool" class:active={activeTool === "audio"} type="button" title="Extract audio" onclick={() => selectTool("audio")} disabled={!info}>
          <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-audio" /></svg><span class="ws-label">Audio</span>
        </button>
      {/if}
      {#if !info || info.video}
        <button class="side-rail-row ws-rail-tool" class:active={activeTool === "frame"} type="button" title="Extract a frame" onclick={() => selectTool("frame")} disabled={!info}>
          <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-frame" /></svg><span class="ws-label">Frame</span>
        </button>
        <button class="side-rail-row ws-rail-tool" class:active={activeTool === "gif"} type="button" title="Make a GIF" onclick={() => selectTool("gif")} disabled={!info}>
          <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-gif" /></svg><span class="ws-label">GIF</span>
        </button>
      {/if}
    {/if}
  </aside>

  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <section class="media-center" oncontextmenu={mediaMenu} aria-label="Preview and timeline">
    <div class="media-preview" bind:this={previewEl}>
      <div class="preview-top">
        <span class="preview-label">Preview</span>
        <div class="preview-controls">
          <!-- Working copy and original state live in the footer (2.6); only a proxy, which
               changes what you see, is flagged here. -->
          {#if previewKind === "proxy" && versionIndex === 0}
            <span
              class="badge proxy"
              title={proxyArtifact
                ? `Proxy ${proxyArtifact.width} × ${proxyArtifact.height}`
                : "Building a proxy preview"}
            >Proxy preview</span>
          {/if}
          {#if isVideo}
            <div class="seg-group preview-seg" role="group" aria-label="Preview scale">
              <button class:active={previewScale === "fit"} aria-pressed={previewScale === "fit"} type="button" onclick={() => (previewScale = "fit")}>Fit</button>
              <button class:active={previewScale === "actual"} aria-pressed={previewScale === "actual"} type="button" title="Actual size" onclick={() => (previewScale = "actual")}>100%</button>
            </div>
          {/if}
        </div>
      </div>

      <div class="stage" class:actual={previewScale === "actual"} class:audio={!isVideo}>
        <div class="stage-inner" bind:this={stageInner}>
          {#if loading}
            <div class="preview-state">
              <span class="pulse"></span>
              <b>Reading media…</b>
            </div>
          {:else if infoError}
            <div class="preview-state error">
              <b>This media could not be opened</b>
              <span>{infoError}</span>
            </div>
          {:else if !previewUrl && proxyState === "loading"}
            <div class="preview-state">
              <span class="pulse"></span>
              <b>Building a preview…</b>
              <span>{proxyProgress === null ? "Preparing the proxy" : `${Math.round(proxyProgress)}%`}</span>
              <button type="button" class="state-cancel" onclick={cancelProxyJob}>Cancel</button>
            </div>
          {:else if proxyState === "error"}
            <div class="preview-state error">
              <b>This codec could not be previewed</b>
              <span>{proxyError}</span>
              <button type="button" class="state-retry" onclick={() => loadProxy(true)}>Try again</button>
            </div>
          {:else if previewError}
            <div class="preview-state error">
              <b>Preview unavailable</b>
              <span>{previewError}</span>
              <button
                type="button"
                class="state-retry"
                onclick={() => (previewKind === "proxy" ? loadProxy(true) : handleMediaError())}
              >Try a proxy</button>
            </div>
          {:else if isVideo}
            <div
              class="video-frame"
              style:width={`${frameSize.width}px`}
              style:height={`${frameSize.height}px`}
            >
              <video
                bind:this={mediaEl}
                src={previewUrl || undefined}
                playsinline
                preload="auto"
                onloadedmetadata={handleLoadedMetadata}
                ontimeupdate={handleTimeUpdate}
                onplay={handlePlay}
                onpause={handlePause}
                onended={handleEnded}
                onerror={handleMediaError}
              >
                <track kind="captions" />
              </video>
              {#if activeTool === "crop" && info}
                <MediaCropOverlay
                  rect={cropRect}
                  aspect={cropAspect}
                  onchange={handleCropRect}
                />
              {/if}
            </div>
          {:else}
            <div class="audio-stage">
              <div class="audio-wave">
                {#if waveformState === "ready" && peaks}
                  <Waveform {peaks} />
                {:else if waveformState === "loading"}
                  <div class="audio-wait">Reading audio…</div>
                {:else}
                  <div class="audio-wait">No waveform yet</div>
                {/if}
              </div>
              <div class="audio-facts">
                <b>{info?.format ?? "Audio"}</b>
                {#if audioFacts.length}
                  <span class="audio-meta">
                    {#each audioFacts as fact (fact)}<span>{fact}</span>{/each}
                  </span>
                {/if}
              </div>
            </div>
            <audio
              bind:this={mediaEl}
              src={previewUrl || undefined}
              preload="auto"
              onloadedmetadata={handleLoadedMetadata}
              ontimeupdate={handleTimeUpdate}
              onplay={handlePlay}
              onpause={handlePause}
              onended={handleEnded}
              onerror={handleMediaError}
            ></audio>
          {/if}

          <!-- Video only: on audio the overlay sat on the waveform next to the transport's
               own Play (2.15). -->
          {#if isVideo && previewUrl && !playing && !loading && !infoError && activeTool !== "crop"}
            <button class="play-overlay" type="button" aria-label="Play preview" onclick={togglePlay}>
              <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-play" /></svg>
            </button>
          {/if}

          {#if editBusy}
            <div class="edit-overlay" role="status" aria-live="polite">
              <div class="edit-card">
                <b>Applying edit…</b>
                <span>{editProgressDisplay === null ? "Working" : `${Math.round(editProgressDisplay)}%`}</span>
                <div class="edit-bar"><i style:width={`${editProgressDisplay ?? 8}%`}></i></div>
                <button type="button" onclick={cancelEdit}>Cancel</button>
              </div>
            </div>
          {/if}
        </div>
      </div>

      <div class="transport">
        {#if isVideo}
          <button class="iconbtn" type="button" title="Previous frame" aria-label="Previous frame" onclick={() => stepFrame(-1)}>
            <svg class="ico mirror" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-forward" /></svg>
          </button>
        {/if}
        <button class="iconbtn playbtn" type="button" title={playing ? "Pause" : "Play"} aria-label={playing ? "Pause" : "Play"} onclick={togglePlay} disabled={!previewUrl} bind:this={playButton}>
          <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href={playing ? "#i-pause" : "#i-play"} /></svg>
        </button>
        {#if isVideo}
          <button class="iconbtn" type="button" title="Next frame" aria-label="Next frame" onclick={() => stepFrame(1)}>
            <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-forward" /></svg>
          </button>
        {/if}
        <span class="timecode">
          {formatTimecode(playhead)} <span>/ {formatTimecode(duration)}</span>
        </span>
        <span class="spacer"></span>
        <button class="tbtn" type="button" title={muted ? "Unmute" : "Mute"} aria-label="Mute" aria-pressed={muted} onclick={toggleMute}>
          <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href={muted ? "#i-mute" : "#i-volume"} /></svg>
        </button>
        <button class="tbtn" class:on={loop} type="button" title="Loop the selected range" aria-pressed={loop} onclick={toggleLoop}>
          <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-loop" /></svg><span class="ws-label">Loop</span>
        </button>
        {#if isVideo}
          <button class="tbtn" type="button" title="Full Screen" aria-label="Full Screen" onclick={toggleFullscreen}>
            <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-full" /></svg>
          </button>
        {/if}
      </div>
    </div>

    <MediaTimeline
      {duration}
      {inPoint}
      {outPoint}
      {playhead}
      fps={info?.fps ?? 0}
      {peaks}
      hasVideo={isVideo}
      hasAudio={isAudio}
      {snap}
      {zoom}
      {playing}
      {waveformState}
      {waveformError}
      {waveformProgress}
      {filmstripUrl}
      {filmstripState}
      {filmstripError}
      {filmstripProgress}
      onSeek={seekTo}
      onInPreview={previewIn}
      onOutPreview={previewOut}
      onInCommit={commitIn}
      onOutCommit={commitOut}
      onZoom={(next) => (zoom = next)}
      onSnapToggle={() => (snap = !snap)}
      onTogglePlay={togglePlay}
      onCancelWaveform={cancelWaveformJob}
      onCancelFilmstrip={cancelFilmstripJob}
      onRetryWaveform={() => void loadWaveform()}
      onRetryFilmstrip={() => void loadFilmstrip()}
    />
  </section>

  {#if inspectorOpen}
    <!-- Only shown where the inspector overlays (compact and narrow; workspaces/layout.css).
         Escape and the panel's close button are the keyboard paths. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="ws-scrim" role="presentation" onclick={closeInspector}></div>
    <MediaInspector
      {info}
      {activeTool}
      {cropRect}
      {cropAspect}
      {lastCompress}
      {playhead}
      {inPoint}
      {outPoint}
      {duration}
      {settings}
      busy={exportBusy || actionBusy || editBusy}
      progress={editBusy ? editProgressDisplay : exportProgress}
      error={editError || exportError || actionError}
      {lastExport}
      {history}
      canUndo={undoStack.length > 0}
      undoText={undoLabel("undo", undoStack.at(-1)?.label)}
      redoText={undoLabel("redo", redoStack.at(-1)?.label)}
      {hasRange}
      canRedo={redoStack.length > 0}
      onSettings={updateSettings}
      onRange={handleRange}
      onEdit={applyEdit}
      onCropRect={handleCropRect}
      onCropAspect={(aspect) => (cropAspect = aspect)}
      onExport={exportTrim}
      onFrame={extractFrame}
      onGif={makeGif}
      onExtractAudio={extractAudio}
      onCancel={() => {
        if (editBusy) cancelEdit();
        else if (exportBusy) exportAbort?.abort();
      }}
      onUndo={undoRange}
      onRedo={redoRange}
      onResetRange={resetRange}
      {workingCopyCount}
      {workingCacheBytes}
      onResetOriginal={resetToOriginal}
      onClose={closeInspector}
    />
  {/if}

</section>

<style>
  /* Columns: the shared rail, the preview and the inspector (docs/VISUAL_AUDIT.md 2.5).
     The rail and the inspector take their box from .side-rail / .ws-panel; only the grid
     lives here. Narrow layouts follow the window's width, not the viewport's (2.3). */
  .mediaworkspace {
    position: relative;
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: var(--rail-width) minmax(0, 1fr) var(--inspector-width, 300px);
    background: var(--bg-canvas);
    color: var(--text-primary);
  }
  .mediaworkspace.inspector-hidden {
    grid-template-columns: var(--rail-width) minmax(0, 1fr);
  }
  .media-rail {
    width: auto;
    min-height: 0;
  }
  .media-center {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-canvas);
  }
  .media-preview {
    flex: 1;
    min-height: 200px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--media-preview-bg);
    color: var(--media-preview-text);
  }
  .media-preview:fullscreen { width: 100vw; height: 100vh; }
  .preview-top {
    position: relative;
    z-index: 3;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 12px;
  }
  .preview-label { font-size: var(--text-xs); color: var(--media-preview-muted); }
  .preview-controls { display: flex; align-items: center; gap: 8px; }
  .badge {
    padding: 0;
    border: 0;
    font-size: var(--text-xs);
    white-space: nowrap;
  }
  .badge.proxy { color: var(--media-proxy); }
  /* The shared segmented group (app.css .seg-group) sets the size; on the dark preview
     only its colours change. */
  .preview-seg {
    border-color: var(--media-preview-border);
    background: var(--media-preview-panel);
  }
  .preview-seg > button {
    border-right-color: var(--media-preview-border);
    color: var(--media-preview-muted);
  }
  .preview-seg > button:hover { background: var(--media-preview-border); color: var(--media-preview-text); }
  .preview-seg > button.active { background: var(--media-preview-border); color: var(--media-preview-text); }
  .stage {
    flex: 1;
    min-height: 0;
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4px 28px 12px;
    overflow: hidden;
  }
  .stage.actual { align-items: flex-start; justify-content: flex-start; overflow: auto; padding: 4px 20px 12px; }
  .stage.audio { padding: 12px 28px; }
  .stage-inner {
    position: relative;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .stage.actual .stage-inner {
    width: max-content;
    height: max-content;
    min-width: 100%;
    min-height: 100%;
    align-items: flex-start;
    justify-content: flex-start;
  }
  .video-frame { position: relative; flex: none; overflow: hidden; }
  .video-frame video {
    display: block;
    width: 100%;
    height: 100%;
    border: 1px solid var(--media-preview-border);
    background: var(--media-preview-bg);
  }
  .stage audio { display: none; }
  .audio-stage {
    width: min(720px, 100%);
    padding: 18px 20px 16px;
    border: 1px solid var(--media-preview-border);
    border-radius: var(--radius-panel);
    background: var(--media-preview-panel);
  }
  .audio-wave { height: 112px; }
  .audio-wait { display: grid; place-items: center; height: 100%; color: var(--media-preview-muted); font-size: var(--text-xs); }
  .audio-facts { display: flex; flex-direction: column; gap: 2px; margin-top: 12px; }
  .audio-facts b { font-size: var(--text-sm); font-weight: 500; }
  .audio-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: var(--text-xs); color: var(--media-preview-muted); }
  .preview-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    max-width: 460px;
    padding: 18px;
    text-align: center;
    color: var(--media-preview-muted);
    font-size: var(--text-xs);
    line-height: 1.5;
  }
  .preview-state b { font-size: var(--text-sm); font-weight: 500; color: var(--media-preview-text); }
  .preview-state.error b { color: color-mix(in srgb, var(--color-red-600) 45%, var(--media-preview-text)); }
  .pulse {
    width: 22px;
    height: 22px;
    margin-bottom: 4px;
    border: 1px solid var(--media-preview-border);
    border-top-color: var(--action-primary);
    border-radius: 50%;
    animation: spin 900ms linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  .state-cancel,
  .state-retry {
    margin-top: 4px;
    padding: 4px 9px;
    border: 1px solid var(--media-preview-border);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--media-preview-text);
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .state-cancel:hover,
  .state-retry:hover { background: var(--media-preview-panel); }
  .play-overlay {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 2;
    width: 58px;
    height: 58px;
    display: grid;
    place-items: center;
    border: 1px solid color-mix(in srgb, var(--media-preview-text) 24%, transparent);
    border-radius: 50%;
    background: color-mix(in srgb, var(--media-preview-bg) 68%, transparent);
    color: var(--media-preview-text);
    backdrop-filter: blur(10px);
    cursor: pointer;
    box-shadow: var(--media-stage-shadow);
  }
  .play-overlay:hover { background: color-mix(in srgb, var(--action-primary) 85%, transparent); border-color: var(--action-primary); }
  .play-overlay .ico { width: 22px; height: 22px; margin-left: 2px; }
  .edit-overlay {
    position: absolute;
    inset: 0;
    z-index: 6;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--media-preview-bg) 58%, transparent);
    backdrop-filter: blur(2px);
  }
  .edit-card {
    width: min(300px, 84%);
    padding: 14px 16px;
    border-radius: var(--radius-panel);
    background: var(--media-preview-panel);
    color: var(--media-preview-text);
    box-shadow: var(--media-stage-shadow);
    font-size: var(--text-xs);
  }
  .edit-card b { display: block; font-size: var(--text-sm); font-weight: 500; }
  .edit-card > span { display: block; margin-top: 2px; color: var(--media-preview-muted); font-variant-numeric: tabular-nums; }
  .edit-bar { height: 4px; margin-top: 8px; overflow: hidden; border-radius: var(--radius-pill); background: var(--media-preview-border); }
  .edit-bar i { display: block; height: 100%; background: var(--action-primary); transition: width 120ms linear; }
  .edit-card button {
    margin-top: 9px;
    padding: 4px 9px;
    border: 1px solid var(--media-preview-border);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--media-preview-text);
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .edit-card button:hover { background: var(--media-preview-border); }
  .transport {
    flex: none;
    height: 44px;
    display: flex;
    align-items: center;
    gap: 3px;
    padding: 0 10px;
    border-top: 1px solid var(--media-preview-border);
    background: var(--media-preview-panel);
  }
  .transport .iconbtn { width: var(--control-sm); height: var(--control-sm); min-width: 0; border-color: transparent; background: transparent; color: var(--media-preview-muted); }
  .transport .iconbtn:hover:not(:disabled) { background: var(--media-preview-border); color: var(--media-preview-text); }
  .transport .iconbtn:disabled { opacity: 0.35; cursor: default; }
  .transport .playbtn {
    width: var(--control-md);
    height: var(--control-md);
    margin: 0 3px;
    border-radius: 50%;
    background: var(--media-preview-text);
    color: var(--media-preview-bg);
    border-color: var(--media-preview-text);
  }
  .transport .playbtn:hover:not(:disabled) { background: var(--media-preview-text); color: var(--media-preview-bg); filter: brightness(1.08); }
  .transport .playbtn .ico { width: 16px; height: 16px; }
  .timecode { margin-left: 6px; color: var(--media-preview-text); font-size: var(--text-xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .timecode span { color: var(--media-preview-muted); }
  .spacer { flex: 1; }
  .transport .tbtn {
    display: flex;
    align-items: center;
    gap: 4px;
    height: var(--control-sm);
    padding: 0 6px;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--media-preview-muted);
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .transport .tbtn:hover { background: var(--media-preview-border); color: var(--media-preview-text); }
  .transport .tbtn.on { color: var(--action-primary); }
  .transport .tbtn .ico { width: 16px; height: 16px; }
  .transport .ico.mirror { transform: scaleX(-1); }
  /* Compact: the inspector overlays as a drawer (workspaces/layout.css .ws-panel), so it
     never takes a column. */
  @container workspace (max-width: 960px) {
    .mediaworkspace,
    .mediaworkspace.inspector-hidden { grid-template-columns: var(--rail-width) minmax(0, 1fr); }
  }
  /* Narrow: the rail is a strip of icon buttons above the preview; the inspector is a
     bottom sheet. */
  @container workspace (max-width: 600px) {
    .mediaworkspace,
    .mediaworkspace.inspector-hidden {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
    }
    .stage { padding: 4px 12px 10px; }
  }
</style>
