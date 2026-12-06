<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import MediaTimeline from "../workspaces/media/MediaTimeline.svelte";
  import MediaInspector from "../workspaces/media/MediaInspector.svelte";
  import MediaCropOverlay from "../workspaces/media/MediaCropOverlay.svelte";
  import Waveform from "../workspaces/media/Waveform.svelte";
  import {
    canPlayDirect,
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
    type MediaArtifact,
    type MediaEdit,
    type MediaEditResult,
    type MediaInfo,
    type MediaPeaks,
    type MediaProgress,
    type MediaStatus,
    type MediaTool,
    type Peak,
    type SessionSnapshot,
    type SessionVersion,
    type TrimQuality,
    type TrimRequest,
    type TrimResult,
    type TrimSettings,
  } from "./media";

  type Doc = {
    path: string;
    name: string;
    ext?: string;
    size: string;
    detail?: string;
  };

  export let doc: Doc;
  export let onNotify: (message: string) => void = () => {};
  export let onStatus: (status: MediaStatus) => void = () => {};
  export let onHistoryState: (state: { canUndo: boolean; canRedo: boolean }) => void = () => {};

  type JobStage = "proxy" | "waveform" | "filmstrip" | "trim" | "edit";

  function createSessionId(): string {
    const random = globalThis.crypto?.randomUUID?.();
    return (
      random ??
      `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    );
  }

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

  let versions: SessionVersion[] = [];
  let versionIndex = 0;
  let currentVersion: SessionVersion | null = null;
  let session = createSessionId();

  let info: MediaInfo | null = null;
  let infoError = "";
  let loading = true;

  let previewUrl = "";
  let previewKind: "direct" | "proxy" = "direct";
  let previewError = "";
  let proxyState: "idle" | "loading" | "ready" | "error" = "idle";
  let proxyError = "";
  let proxyArtifact: MediaArtifact | null = null;
  let directProxyTried = false;
  let proxyJob = "";

  let peaks: Peak[] | null = null;
  let waveformState: "idle" | "loading" | "ready" | "error" = "idle";
  let waveformError = "";
  let waveformProgress: number | null = null;
  let waveformJob = "";

  let filmstripUrl = "";
  let filmstripState: "idle" | "loading" | "ready" | "error" = "idle";
  let filmstripError = "";
  let filmstripProgress: number | null = null;
  let filmstripJob = "";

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
  let editJob = "";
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
  let exportJob = "";
  let lastExport: TrimResult | null = null;
  let actionBusy = false;
  let actionError = "";

  let history: HistoryEntry[] = [];
  let undoStack: SessionSnapshot[] = [];
  let redoStack: SessionSnapshot[] = [];
  let rangeDragStart: SessionSnapshot | null = null;
  let historyId = 1;

  let jobProgress: Record<string, number | null> = {};
  let activeJobs: Record<string, JobStage> = {};
  let mediaEl: HTMLMediaElement | undefined;
  let previewEl: HTMLDivElement | undefined;
  let stageInner: HTMLDivElement | undefined;
  let stageObserver: ResizeObserver | undefined;
  let stageInnerWidth = 0;
  let stageInnerHeight = 0;
  let unlisten: (() => void) | undefined;
  let rafId = 0;

  $: sourceExtension = (doc.ext || doc.name.split(".").pop() || "").toLowerCase();
  $: currentVersion = versions[versionIndex] ?? null;
  $: info = currentVersion?.info ?? null;
  $: workingPath = currentVersion?.path ?? doc.path;
  $: workingExtension = (workingPath.split(".").pop() || sourceExtension).toLowerCase();
  $: currentBytes = currentVersion?.bytes ?? info?.bytes ?? 0;
  $: workingCopyCount = Math.max(0, versions.length - 1);
  $: workingCacheBytes = versions.slice(1).reduce((total, item) => total + item.bytes, 0);
  $: isVideo = info?.video ?? false;
  $: isAudio = info?.audio ?? false;
  $: minimumRange = Math.max(frameDuration(info?.fps ?? 0), 0.01);
  $: proxyProgress = proxyJob ? jobProgress[proxyJob] ?? null : null;
  $: editProgressDisplay = editJob ? jobProgress[editJob] ?? null : null;
  $: if (mediaEl) mediaEl.muted = muted;
  $: onHistoryState({ canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
  $: onStatus({
    size: formatBytes(currentBytes),
    duration: formatTimecode(duration),
    selection: formatTimecode(Math.max(0, outPoint - inPoint)),
    zoom: Math.round(zoom * 100),
    saved:
      versionIndex > 0
        ? `Working copy · ${versionIndex} edit${versionIndex === 1 ? "" : "s"}`
        : "Original untouched",
    mode:
      versionIndex > 0
        ? "Working copy"
        : previewKind === "proxy"
          ? "Proxy preview"
          : "Original preview",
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

  let destroyed = false;
  let unlistenClose: (() => void) | undefined;

  onMount(() => {
    void start();
    return () => {
      destroyed = true;
      stopRaf();
      try {
        mediaEl?.pause();
      } catch {
        // Nothing to pause.
      }
      unlisten?.();
      unlistenClose?.();
      void cleanupSession();
    };
  });

  onDestroy(() => {
    destroyed = true;
    stopRaf();
    stageObserver?.disconnect();
  });

  async function start() {
    if (!("__TAURI_INTERNALS__" in window)) {
      loading = false;
      infoError = "Media editing runs in the EditFiles desktop app.";
      return;
    }
    try {
      const { listen } = await import("@tauri-apps/api/event");
      const stop = await listen<MediaProgress>("media-progress", (event) => {
        handleProgress(event.payload);
      });
      if (destroyed) {
        stop();
        return;
      }
      unlisten = stop;
    } catch {
      // The app still works without progress events.
    }
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const stopClose = await getCurrentWindow().onCloseRequested(async () => {
        await cleanupSession();
      });
      if (destroyed) {
        stopClose();
        return;
      }
      unlistenClose = stopClose;
    } catch {
      // Browser preview or window API unavailable.
    }
    if (destroyed) return;
    await loadInfo();
  }

  async function loadInfo() {
    loading = true;
    infoError = "";
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const data = await invoke<MediaInfo>("inspect_media", { path: doc.path });
      const direct = canPlayDirect(data, sourceExtension);
      const original: SessionVersion = {
        path: doc.path,
        info: data,
        bytes: data.bytes,
        label: "Original",
        peaks: null,
        filmstripUrl: "",
        filmstripFrames: 0,
        proxyPath: null,
        previewKind: direct ? "direct" : "proxy",
      };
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
        format: data.video ? "mp4" : "m4a",
        height: "source",
        quality: "balanced",
        audio: data.audio ? "aac" : "remove",
      };
      previewKind = original.previewKind;
      previewUrl = direct ? convertFileSrc(doc.path) : "";
      proxyState = "idle";
      recordingHistory(`Opened · ${formatTimecode(duration)}`);
      await tick();
      if (!direct) void loadProxy();
      if (data.audio && duration > 0) void loadWaveform();
      if (data.video && duration > 0) void loadFilmstrip();
      void cleanCache();
    } catch (error) {
      infoError =
        typeof error === "string"
          ? error
          : "The media details could not be read.";
    } finally {
      loading = false;
    }
  }

  async function cleanCache() {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("clean_media_cache");
    } catch {
      // Cache cleanup is best-effort.
    }
  }

  function updateVersion(index: number, patch: Partial<SessionVersion>) {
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
    if (proxyJob) void cancelJob(proxyJob);
    if (waveformJob) void cancelJob(waveformJob);
    if (filmstripJob) void cancelJob(filmstripJob);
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
    proxyState = version.previewKind === "proxy" && version.proxyPath ? "ready" : "idle";
    previewUrl =
      version.previewKind === "proxy"
        ? version.proxyPath
          ? convertFileSrc(version.proxyPath)
          : ""
        : convertFileSrc(version.path);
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
    if (version.previewKind === "proxy" && !version.proxyPath) void loadProxy(true, index);
  }

  async function loadProxy(force = false, index = versionIndex) {
    if (proxyState === "loading" && !force) return;
    const version = versions[index];
    if (!version) return;
    if (index === versionIndex) {
      proxyState = "loading";
      proxyError = "";
      previewError = "";
    }
    const job = newJob("proxy");
    proxyJob = job;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<MediaArtifact>("media_proxy", {
        source: version.path,
        job,
      });
      if (proxyJob !== job) return;
      if (versions[index]?.path !== version.path) return;
      updateVersion(index, { proxyPath: result.path, previewKind: "proxy" });
      if (index !== versionIndex) return;
      proxyArtifact = result;
      previewKind = "proxy";
      previewUrl = convertFileSrc(result.path);
      proxyState = "ready";
      await tick();
      try {
        if (mediaEl) mediaEl.currentTime = clamp(playhead, 0, duration || playhead);
      } catch {
        // The proxy can start at zero if the seek fails.
      }
    } catch (error) {
      if (proxyJob !== job) return;
      if (index !== versionIndex) return;
      proxyState = "error";
      proxyError = isCanceled(error)
        ? "Canceled."
        : typeof error === "string"
          ? error
          : "A preview could not be built for this codec.";
    } finally {
      finishJob(job);
      if (proxyJob === job) proxyJob = "";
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
    const job = newJob("waveform");
    waveformJob = job;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<MediaPeaks>("media_waveform", {
        source: version.path,
        job,
      });
      if (waveformJob !== job) return;
      if (versions[index]?.path !== version.path) return;
      updateVersion(index, { peaks: result.buckets });
      if (index !== versionIndex) return;
      peaks = result.buckets;
      waveformState = "ready";
    } catch (error) {
      if (waveformJob !== job) return;
      if (index !== versionIndex) return;
      waveformState = "error";
      waveformError = isCanceled(error)
        ? "Canceled."
        : typeof error === "string"
          ? error
          : "The audio waveform could not be read.";
    } finally {
      finishJob(job);
      if (waveformJob === job) {
        waveformJob = "";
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
    const job = newJob("filmstrip");
    filmstripJob = job;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<MediaArtifact>("media_filmstrip", {
        source: version.path,
        job,
      });
      if (filmstripJob !== job) return;
      if (versions[index]?.path !== version.path) return;
      const url = convertFileSrc(result.path);
      updateVersion(index, {
        filmstripUrl: url,
        filmstripFrames: result.frames,
      });
      if (index !== versionIndex) return;
      filmstripUrl = url;
      filmstripState = "ready";
    } catch (error) {
      if (filmstripJob !== job) return;
      if (index !== versionIndex) return;
      filmstripState = "error";
      filmstripError = isCanceled(error)
        ? "Canceled."
        : typeof error === "string"
          ? error
          : "The filmstrip could not be built.";
    } finally {
      finishJob(job);
      if (filmstripJob === job) {
        filmstripJob = "";
        filmstripProgress = null;
      }
    }
  }

  function labelForEdit(edit: MediaEdit, result: MediaEditResult): string {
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
    }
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
    const job = newJob("edit");
    editJob = job;
    editProgress = 0;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<MediaEditResult>("media_apply_edit", {
        job,
        session,
        source: version.path,
        edit,
      });
      if (editJob !== job) return;
      versions = versions.slice(0, versionIndex + 1);
      const next: SessionVersion = {
        path: result.path,
        info: result.info,
        bytes: result.bytes,
        label: labelForEdit(edit, result),
        peaks: null,
        filmstripUrl: "",
        filmstripFrames: 0,
        proxyPath: null,
        previewKind: "direct",
      };
      versions = [...versions, next];
      versionIndex = versions.length - 1;
      pushUndo(previous);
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
      if (editJob !== job) return;
      editError = isCanceled(error)
        ? "Canceled."
        : typeof error === "string"
          ? error
          : "The edit could not be applied.";
      if (!isCanceled(error)) onNotify(editError);
    } finally {
      finishJob(job);
      if (editJob === job) {
        editJob = "";
        editProgress = null;
      }
      editBusy = false;
    }
  }

  function cancelEdit() {
    if (editJob) void cancelJob(editJob);
  }

  function resetToOriginal() {
    if (editBusy || exportBusy || actionBusy) return;
    if (versionIndex === 0) return;
    pushUndo({ versionIndex, inPoint, outPoint });
    redoStack = [];
    restoreVersion(0);
    lastCompress = null;
    recordingHistory("Reset to original");
    onNotify("Reset to the original. The file on disk was never changed.");
  }

  async function cleanupSession() {
    await cancelAllJobs();
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("clear_media_session", { session });
    } catch {
      // The cache is best-effort.
    }
  }

  function newJob(stage: JobStage): string {
    const random = globalThis.crypto?.randomUUID?.();
    const job =
      random ??
      `job-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    activeJobs = { ...activeJobs, [job]: stage };
    jobProgress = { ...jobProgress, [job]: 0 };
    return job;
  }

  function finishJob(job: string) {
    const jobs = { ...activeJobs };
    delete jobs[job];
    activeJobs = jobs;
    const progress = { ...jobProgress };
    delete progress[job];
    jobProgress = progress;
  }

  function handleProgress(payload: MediaProgress) {
    if (!(payload.job in activeJobs)) return;
    jobProgress = { ...jobProgress, [payload.job]: payload.percent };
    if (payload.job === waveformJob) waveformProgress = payload.percent;
    if (payload.job === filmstripJob) filmstripProgress = payload.percent;
    if (payload.job === exportJob) exportProgress = payload.percent;
  }

  function isCanceled(error: unknown): boolean {
    return typeof error === "string" && error.toLowerCase().includes("canceled");
  }

  async function cancelJob(job: string) {
    if (!job) return;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("cancel_media_job", { job });
    } catch {
      // The job may already be gone.
    }
  }

  async function cancelAllJobs() {
    const jobs = Object.keys(activeJobs);
    for (const job of jobs) await cancelJob(job);
  }

  function cancelProxyJob() {
    void cancelJob(proxyJob);
  }

  function cancelWaveformJob() {
    void cancelJob(waveformJob);
  }

  function cancelFilmstripJob() {
    void cancelJob(filmstripJob);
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
      "This codec could not be played in the local preview. The original is untouched.";
  }

  function handleLoadedMetadata() {
    if (!mediaEl) return;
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

  function pushUndo(snapshot: SessionSnapshot) {
    undoStack = [...undoStack, snapshot];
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
    inspectorOpen = true;
    actionError = "";
    if (tool === "crop") {
      try {
        mediaEl?.pause();
      } catch {
        // Nothing to pause.
      }
    }
  }

  function closeInspector() {
    inspectorOpen = false;
  }

  function handleCropRect(next: CropRect) {
    cropRect = next;
  }

  function buildRequest(destination: string): TrimRequest {
    const format = settings.mode === "copy" ? "source" : settings.format;
    const height =
      settings.height === "source" ? null : Number(settings.height);
    return {
      source: workingPath,
      destination,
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
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: `${fileStem(doc.name)}-trim.${extension}`,
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      });
      if (typeof destination !== "string") return;
      exportBusy = true;
      const job = newJob("trim");
      exportJob = job;
      exportProgress = 0;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<TrimResult>("trim_media", {
        job,
        request: buildRequest(destination),
      });
      lastExport = result;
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
      exportError = isCanceled(error)
        ? "Canceled."
        : typeof error === "string"
          ? error
          : "The trimmed copy could not be written.";
      if (!isCanceled(error)) onNotify(exportError);
    } finally {
      if (exportJob) finishJob(exportJob);
      exportJob = "";
      exportProgress = null;
      exportBusy = false;
    }
  }

  async function extractFrame() {
    if (actionBusy || exportBusy || editBusy) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: `${fileStem(doc.name)}-frame.png`,
        filters: [{ name: "PNG", extensions: ["png"] }],
      });
      if (typeof destination !== "string") return;
      actionBusy = true;
      actionError = "";
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ bytes: number }>("extract_frame", {
        source: workingPath,
        destination,
        time: playhead,
      });
      recordingHistory(`Saved frame · ${formatTimecode(playhead)}`);
      onNotify(`Frame written (${formatBytes(result.bytes)}). The original is untouched.`);
    } catch (error) {
      actionError =
        typeof error === "string"
          ? error
          : "The frame could not be written.";
      onNotify(actionError);
    } finally {
      actionBusy = false;
    }
  }

  async function extractAudio(format: string) {
    if (actionBusy || exportBusy || editBusy) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: `${fileStem(doc.name)}-audio.${format}`,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (typeof destination !== "string") return;
      actionBusy = true;
      actionError = "";
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ bytes: number }>("extract_audio", {
        source: workingPath,
        destination,
      });
      recordingHistory(`Extracted ${format.toUpperCase()} audio`);
      onNotify(`Audio copy written (${formatBytes(result.bytes)}). The original is untouched.`);
    } catch (error) {
      actionError =
        typeof error === "string"
          ? error
          : "The audio track could not be written.";
      onNotify(actionError);
    } finally {
      actionBusy = false;
    }
  }

  async function convertCopy(format: string) {
    if (actionBusy || exportBusy || editBusy) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: `${fileStem(doc.name)}-converted.${format}`,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (typeof destination !== "string") return;
      actionBusy = true;
      actionError = "";
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ bytes: number }>("convert_media", {
        source: workingPath,
        destination,
        format,
      });
      recordingHistory(`Converted to ${format.toUpperCase()}`);
      onNotify(
        `Converted a ${format.toUpperCase()} copy (${formatBytes(result.bytes)}). The original is untouched.`,
      );
    } catch (error) {
      actionError =
        typeof error === "string"
          ? error
          : "The converted copy could not be written.";
      onNotify(actionError);
    } finally {
      actionBusy = false;
    }
  }

  async function makeGif() {
    if (actionBusy || exportBusy || editBusy) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: `${fileStem(doc.name)}.gif`,
        filters: [{ name: "GIF", extensions: ["gif"] }],
      });
      if (typeof destination !== "string") return;
      actionBusy = true;
      actionError = "";
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ bytes: number }>("convert_media", {
        source: workingPath,
        destination,
        format: "gif",
      });
      recordingHistory("Wrote a GIF copy");
      onNotify(`Wrote a GIF (${formatBytes(result.bytes)}). The original is untouched.`);
    } catch (error) {
      actionError =
        typeof error === "string"
          ? error
          : "The GIF could not be written.";
      onNotify(actionError);
    } finally {
      actionBusy = false;
    }
  }

  async function saveCopy() {
    if (actionBusy || exportBusy || editBusy) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: `${fileStem(doc.name)}-copy.${workingExtension || "media"}`,
        filters: workingExtension
          ? [{ name: workingExtension.toUpperCase(), extensions: [workingExtension] }]
          : undefined,
      });
      if (typeof destination !== "string") return;
      actionBusy = true;
      actionError = "";
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("copy_file", {
        source: workingPath,
        destination,
      });
      recordingHistory("Saved an exact copy");
      onNotify(`Saved a copy (${formatBytes(bytes)}). The original is untouched.`);
    } catch (error) {
      actionError =
        typeof error === "string"
          ? error
          : "The copy could not be written.";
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

  export function focusTrim(): void {
    selectTool("trim");
  }

  function undoRange() {
    if (editBusy || exportBusy || actionBusy) return;
    // Separate name avoids a self-reference inside the exported function.
    const previous = undoStack[undoStack.length - 1];
    if (!previous) return;
    redoStack = [...redoStack, { versionIndex, inPoint, outPoint }];
    undoStack = undoStack.slice(0, -1);
    restoreVersion(previous.versionIndex, true);
    inPoint = previous.inPoint;
    outPoint = previous.outPoint;
    playhead = clamp(playhead, inPoint, outPoint);
    seekTo(playhead);
    lastCompress = null;
    recordingHistory("Undo");
  }

  function redoRange() {
    if (editBusy || exportBusy || actionBusy) return;
    const next = redoStack[redoStack.length - 1];
    if (!next) return;
    undoStack = [...undoStack, { versionIndex, inPoint, outPoint }];
    redoStack = redoStack.slice(0, -1);
    restoreVersion(next.versionIndex, true);
    inPoint = next.inPoint;
    outPoint = next.outPoint;
    playhead = clamp(playhead, inPoint, outPoint);
    seekTo(playhead);
    lastCompress = null;
    recordingHistory("Redo");
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (target.closest("input, select, textarea")) return;
    if (target.closest("button") && !target.classList.contains("scrub-surface")) return;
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
>
  <aside class="media-rail" aria-label="Media tools">
    <p class="rail-title">Media</p>
    {#if info}
      <div class="filemeta">
        <b title={doc.name}>{doc.name}</b>
        <span>{formatTimecode(duration)} · {formatBytes(currentBytes)}</span>
        {#if info.video}
          <span>{info.format}{info.width ? ` · ${info.width} × ${info.height}` : ""}</span>
          {#if info.videoCodec || info.audioCodec}
            <span>
              {info.videoCodec ? info.videoCodec.toUpperCase() : ""}{info.videoCodec && info.audioCodec ? " · " : ""}{info.audioCodec ? info.audioCodec.toUpperCase() : ""}
            </span>
          {/if}
        {:else}
          <span>
            {info.format}{info.audioRate ? ` · ${(info.audioRate / 1000).toFixed(1)} kHz` : ""}{info.audioChannels ? ` · ${info.audioChannels === 1 ? "Mono" : info.audioChannels === 2 ? "Stereo" : `${info.audioChannels} channels`}` : ""}
          </span>
        {/if}
        <div class="chips">
          {#if info.video}<span class="chip">Video</span>{/if}
          {#if info.audio}<span class="chip">Audio</span>{/if}
          <span class="chip">Local</span>
          {#if versionIndex > 0}<span class="chip">Working copy</span>{/if}
          {#if previewKind === "proxy"}<span class="chip proxy">Proxy</span>{/if}
        </div>
      </div>
    {:else if loading}
      <p class="rail-loading">Reading media…</p>
    {:else if infoError}
      <p class="rail-loading">{infoError}</p>
    {/if}

    <div class="toolgroup">
      <h2>Edit</h2>
      <button class="rail-tool" class:active={activeTool === "trim"} type="button" onclick={() => selectTool("trim")}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-scissors" /></svg>Trim
      </button>
      <button class="rail-tool" class:active={activeTool === "crop"} type="button" onclick={() => selectTool("crop")} disabled={!info?.video}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-crop" /></svg>Crop
      </button>
      <button class="rail-tool" class:active={activeTool === "resize"} type="button" onclick={() => selectTool("resize")} disabled={!info?.video}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-resize" /></svg>Resize
      </button>
      <button class="rail-tool" class:active={activeTool === "rotate"} type="button" onclick={() => selectTool("rotate")} disabled={!info?.video}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-rotate" /></svg>Rotate
      </button>
      <button class="rail-tool" class:active={activeTool === "speed"} type="button" onclick={() => selectTool("speed")}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-speed" /></svg>Speed
      </button>
      <button class="rail-tool" class:active={activeTool === "compress"} type="button" onclick={() => selectTool("compress")}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-compress" /></svg>Compress
      </button>
    </div>

    <div class="toolgroup">
      <h2>Extract</h2>
      <button class="rail-tool" class:active={activeTool === "audio"} type="button" onclick={() => selectTool("audio")} disabled={!info?.audio}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-audio" /></svg>Audio
      </button>
      <button class="rail-tool" class:active={activeTool === "frame"} type="button" onclick={() => selectTool("frame")} disabled={!info?.video}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-frame" /></svg>Frame
      </button>
      <button class="rail-tool" class:active={activeTool === "gif"} type="button" onclick={() => selectTool("gif")} disabled={!info?.video}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-gif" /></svg>GIF
      </button>
    </div>

    <div class="toolgroup">
      <h2>Convert</h2>
      <button class="rail-tool" class:active={activeTool === "format"} type="button" onclick={() => selectTool("format")}>
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-convert" /></svg>Format
      </button>
    </div>

    <button class="rail-copy" type="button" onclick={saveCopy} disabled={actionBusy || exportBusy || editBusy || !info}>
      <svg class="ico" viewBox="0 0 24 24"><use href="#i-export" /></svg>Save an exact copy
    </button>

    {#if versionIndex > 0}
      <button class="rail-reset" type="button" onclick={resetToOriginal}>
        Reset to original
      </button>
    {/if}

    <div class="rail-foot">
      <div class="working"><span class="dot"></span>{versionIndex > 0 ? `Working copy · ${versionIndex} edit${versionIndex === 1 ? "" : "s"}` : "Original untouched"}</div>
      Every export writes a new file where you choose.
    </div>
  </aside>

  <section class="media-center">
    <div class="media-preview" bind:this={previewEl}>
      <div class="preview-top">
        <span class="preview-label">Preview</span>
        <div class="preview-controls">
          {#if versionIndex > 0}
            <span class="badge" title="The original stays untouched; this is a cached working copy">Working copy</span>
          {:else if previewKind === "proxy"}
            <span
              class="badge proxy"
              title={proxyArtifact
                ? `Proxy ${proxyArtifact.width} × ${proxyArtifact.height}`
                : "Building a proxy preview"}
            >Proxy preview</span>
          {:else}
            <span class="badge" title="Playing the original file directly">Original preview</span>
          {/if}
          <div class="seg" role="group" aria-label="Preview scale">
            <button class:active={previewScale === "fit"} type="button" onclick={() => (previewScale = "fit")}>Fit</button>
            <button class:active={previewScale === "actual"} type="button" onclick={() => (previewScale = "actual")}>100%</button>
          </div>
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
              <span class="muted">The original file is untouched.</span>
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
                <span>{info?.audioCodec?.toUpperCase() ?? ""}{info?.audioRate ? ` · ${info.audioRate} Hz` : ""}{info?.audioChannels ? ` · ${info.audioChannels === 1 ? "mono" : info.audioChannels === 2 ? "stereo" : `${info.audioChannels} channels`}` : ""}</span>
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

          {#if previewUrl && !playing && !loading && !infoError && activeTool !== "crop"}
            <button class="play-overlay" type="button" aria-label="Play preview" onclick={togglePlay}>
              <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-play" /></svg>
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
        <button class="iconbtn" type="button" title="Previous frame" aria-label="Previous frame" onclick={() => stepFrame(-1)}>
          <svg class="ico" viewBox="0 0 24 24"><use href="#i-back" /></svg>
        </button>
        <button class="iconbtn playbtn" type="button" title={playing ? "Pause" : "Play"} aria-label={playing ? "Pause" : "Play"} onclick={togglePlay} disabled={!previewUrl}>
          <svg class="ico" viewBox="0 0 24 24"><use href={playing ? "#i-pause" : "#i-play"} /></svg>
        </button>
        <button class="iconbtn" type="button" title="Next frame" aria-label="Next frame" onclick={() => stepFrame(1)}>
          <svg class="ico" viewBox="0 0 24 24"><use href="#i-forward" /></svg>
        </button>
        <span class="timecode">
          {formatTimecode(playhead)} <span>/ {formatTimecode(duration)}</span>
        </span>
        <span class="spacer"></span>
        <button class="tbtn" class:on={!muted} type="button" title={muted ? "Unmute" : "Mute"} aria-label={muted ? "Unmute" : "Mute"} onclick={toggleMute}>
          <svg class="ico" viewBox="0 0 24 24"><use href={muted ? "#i-mute" : "#i-volume"} /></svg>
        </button>
        <button class="tbtn" class:on={loop} type="button" title="Loop the selected range" aria-pressed={loop} onclick={toggleLoop}>
          <svg class="ico" viewBox="0 0 24 24"><use href="#i-loop" /></svg>
          Loop
        </button>
        <button class="tbtn" type="button" title="Preview fullscreen" aria-label="Preview fullscreen" onclick={toggleFullscreen}>
          <svg class="ico" viewBox="0 0 24 24"><use href="#i-full" /></svg>
        </button>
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
      onConvert={convertCopy}
      onSaveCopy={saveCopy}
      onCancel={() => {
        if (editJob) cancelEdit();
        else if (exportJob) void cancelJob(exportJob);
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
  .mediaworkspace {
    position: relative;
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 220px minmax(0, 1fr) 300px;
    background: var(--bg-canvas);
    color: var(--text-primary);
  }
  .mediaworkspace.inspector-hidden {
    grid-template-columns: 220px minmax(0, 1fr);
  }
  .media-rail {
    min-height: 0;
    overflow: auto;
    padding: 12px 10px;
    border-right: 1px solid var(--border-subtle);
    background: var(--bg-surface);
  }
  .rail-title {
    margin: 0 0 8px;
    padding: 0 6px;
    font-size: var(--text-2xs);
    font-weight: 500;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--text-secondary);
  }
  .filemeta {
    padding: 0 6px 10px;
    margin-bottom: 8px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .filemeta b {
    display: block;
    margin-bottom: 2px;
    overflow: hidden;
    font-size: var(--text-xs);
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .filemeta span {
    display: block;
    font-size: var(--text-2xs);
    line-height: 1.55;
    color: var(--text-secondary);
  }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 7px; }
  .chip {
    padding: 1px 5px;
    border: 1px solid var(--border-subtle);
    border-radius: 3px;
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-size: 9px;
  }
  .chip.proxy { border-color: var(--border-strong); color: var(--media-proxy); }
  .rail-loading { padding: 0 6px; font-size: var(--text-2xs); line-height: 1.5; color: var(--text-secondary); }
  .toolgroup { margin: 14px 0 0; }
  .toolgroup h2 {
    margin: 0 0 3px;
    padding: 0 6px;
    font-size: 9px;
    font-weight: 500;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--text-secondary);
  }
  .rail-tool {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 30px;
    padding: 0 7px;
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-2xs);
    text-align: left;
    cursor: pointer;
  }
  .rail-tool:hover:not(:disabled) { background: var(--bg-subtle); }
  .rail-tool.active { background: var(--bg-subtle); border-color: var(--border-subtle); font-weight: 500; }
  .rail-tool.active .ico { color: var(--action-primary); }
  .rail-tool:disabled { opacity: 0.38; cursor: default; }
  .rail-tool .ico { width: 15px; height: 15px; color: var(--text-secondary); }
  .rail-copy {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    height: 30px;
    margin-top: 16px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-2xs);
    cursor: pointer;
  }
  .rail-copy:hover:not(:disabled) { background: var(--bg-subtle); color: var(--text-primary); }
  .rail-copy:disabled { opacity: 0.45; cursor: default; }
  .rail-copy .ico { width: 14px; height: 14px; }
  .rail-reset {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 28px;
    margin-top: 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--text-2xs);
    cursor: pointer;
  }
  .rail-reset:hover { background: var(--bg-subtle); color: var(--text-primary); }
  .rail-foot {
    margin: 16px 6px 0;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
    font-size: 9px;
    line-height: 1.55;
    color: var(--text-secondary);
  }
  .working { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; color: var(--text-primary); }
  .dot { width: 5px; height: 5px; border-radius: 50%; background: var(--action-primary); }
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
  .preview-label { font-size: 9px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--media-preview-muted); }
  .preview-controls { display: flex; align-items: center; gap: 8px; }
  .badge {
    padding: 2px 6px;
    border: 1px solid var(--media-preview-border);
    border-radius: 3px;
    color: var(--media-preview-muted);
    font-size: 9px;
    white-space: nowrap;
  }
  .badge.proxy { color: var(--media-proxy); border-color: color-mix(in srgb, var(--media-proxy) 45%, transparent); }
  .seg {
    display: flex;
    overflow: hidden;
    border: 1px solid var(--media-preview-border);
    border-radius: var(--radius-control);
    background: var(--media-preview-panel);
  }
  .seg button {
    height: 24px;
    padding: 0 8px;
    border: 0;
    border-right: 1px solid var(--media-preview-border);
    background: transparent;
    color: var(--media-preview-muted);
    font: inherit;
    font-size: 9px;
    cursor: pointer;
  }
  .seg button:last-child { border-right: 0; }
  .seg button.active { background: var(--media-preview-border); color: var(--media-preview-text); }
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
    background: #050708;
    box-shadow: var(--media-stage-shadow);
  }
  .stage audio { display: none; }
  .audio-stage {
    width: min(720px, 100%);
    padding: 18px 20px 16px;
    border: 1px solid var(--media-preview-border);
    border-radius: var(--radius-panel);
    background: var(--media-preview-panel);
    box-shadow: var(--media-stage-shadow);
  }
  .audio-wave { height: 112px; }
  .audio-wait { display: grid; place-items: center; height: 100%; color: var(--media-preview-muted); font-size: var(--text-2xs); }
  .audio-facts { display: flex; flex-direction: column; gap: 2px; margin-top: 12px; }
  .audio-facts b { font-size: var(--text-sm); font-weight: 500; }
  .audio-facts span { font-size: var(--text-2xs); color: var(--media-preview-muted); }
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
    font-size: var(--text-2xs);
    line-height: 1.5;
  }
  .preview-state b { font-size: var(--text-sm); font-weight: 500; color: var(--media-preview-text); }
  .preview-state.error b { color: #f0b4ac; }
  .preview-state .muted { opacity: 0.8; }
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
    font-size: var(--text-2xs);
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
    border: 1px solid rgb(255 255 255 / 24%);
    border-radius: 50%;
    background: rgb(12 16 19 / 68%);
    color: #f5f2ec;
    backdrop-filter: blur(10px);
    cursor: pointer;
    box-shadow: 0 8px 24px rgb(0 0 0 / 35%);
  }
  .play-overlay:hover { background: rgb(47 116 189 / 85%); border-color: var(--action-primary); }
  .play-overlay .ico { width: 22px; height: 22px; margin-left: 2px; }
  .edit-overlay {
    position: absolute;
    inset: 0;
    z-index: 6;
    display: grid;
    place-items: center;
    background: rgb(8 11 13 / 58%);
    backdrop-filter: blur(2px);
  }
  .edit-card {
    width: min(300px, 84%);
    padding: 14px 16px;
    border: 1px solid var(--media-preview-border);
    border-radius: var(--radius-panel);
    background: var(--media-preview-panel);
    color: var(--media-preview-text);
    box-shadow: var(--media-stage-shadow);
    font-size: var(--text-2xs);
  }
  .edit-card b { display: block; font-size: var(--text-sm); font-weight: 500; }
  .edit-card > span { display: block; margin-top: 2px; color: var(--media-preview-muted); font-variant-numeric: tabular-nums; }
  .edit-bar { height: 4px; margin-top: 8px; overflow: hidden; border-radius: 2px; background: var(--media-preview-border); }
  .edit-bar i { display: block; height: 100%; background: var(--action-primary); transition: width 120ms linear; }
  .edit-card button {
    margin-top: 9px;
    padding: 4px 9px;
    border: 1px solid var(--media-preview-border);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--media-preview-text);
    font: inherit;
    font-size: var(--text-2xs);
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
  .transport .iconbtn { width: 30px; height: 30px; color: var(--media-preview-muted); }
  .transport .iconbtn:hover:not(:disabled) { background: var(--media-preview-border); color: var(--media-preview-text); }
  .transport .iconbtn:disabled { opacity: 0.35; cursor: default; }
  .transport .playbtn {
    width: 34px;
    height: 34px;
    margin: 0 3px;
    border-radius: 50%;
    background: #f5f2ec;
    color: #101417;
    border-color: #f5f2ec;
  }
  .transport .playbtn:hover:not(:disabled) { background: #ffffff; color: #101417; }
  .transport .playbtn .ico { width: 16px; height: 16px; }
  .timecode { margin-left: 6px; color: #c9d1d6; font-size: 10px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .timecode span { color: var(--media-preview-muted); }
  .spacer { flex: 1; }
  .transport .tbtn {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 28px;
    padding: 0 6px;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--media-preview-muted);
    font: inherit;
    font-size: 9px;
    cursor: pointer;
  }
  .transport .tbtn:hover { background: var(--media-preview-border); color: var(--media-preview-text); }
  .transport .tbtn.on { color: var(--action-primary); }
  .transport .tbtn .ico { width: 16px; height: 16px; }
  @media (max-width: 1100px) {
    .mediaworkspace { grid-template-columns: 200px minmax(0, 1fr) 280px; }
    .mediaworkspace.inspector-hidden { grid-template-columns: 200px minmax(0, 1fr); }
  }
  @media (max-width: 960px) {
    .mediaworkspace,
    .mediaworkspace.inspector-hidden { grid-template-columns: 190px minmax(0, 1fr); }
    .media-center { min-width: 0; }
  }
  @media (max-width: 720px) {
    .mediaworkspace,
    .mediaworkspace.inspector-hidden { grid-template-columns: minmax(0, 1fr); }
    .media-rail { display: none; }
    .stage { padding: 4px 12px 10px; }
    .transport .tbtn { font-size: 0; gap: 0; padding: 0 6px; }
  }
</style>
