<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import {
    formatBatchSummary,
    formatBytes,
    formatTimecode,
    type TrimQuality,
  } from "../../media/media";
  import type {
    BatchDestination,
    BatchHost,
    BatchImageOperation,
    BatchItem,
    BatchKind,
    BatchMediaOperation,
    BatchMediaQuality,
    BatchSettings,
    BatchOutcome,
    DataBatchOperation,
  } from "./contracts";
  import { batchJobLabel, batchNameExample, isAudioName } from "./naming";
  import { dataOperation as dataOperationInfo } from "./dataBatch";

  /** The item kind a batch kind takes. */
  const ITEM_KIND = { images: "image", media: "media", data: "data" } as const;
  const KIND_FOR_ITEM = { image: "images", media: "media", data: "data" } as const;
  /** "images", "video and audio", "text and spreadsheets", for sentences. */
  const KIND_WORDS = { images: "images", media: "video and audio", data: "text and spreadsheets" } as const;
  const KIND_TITLES = { images: "Images", media: "Video & audio", data: "Text & spreadsheets" } as const;
  const DATA_GROUPS: [string, DataBatchOperation[]][] = [
    ["Encoding and line endings", ["utf8", "lf", "crlf"]],
    ["Clean up", ["trim", "remove-empty", "pretty-json"]],
    ["Convert", ["csv-tsv", "to-json", "to-xlsx"]],
  ];

  const DESTINATION_KEY = "editfiles.batch.destination";

  export let kind: BatchKind | null = null;
  export let seedPaths: string[] = [];
  export let host: BatchHost;
  export let onHome: () => void = () => {};
  export let onBusyChange: (busy: boolean) => void = () => {};
  /** The window footer. The native shell draws its own, so it passes false. */
  export let showFooter = true;
  /** In a desk window: the window title says "Batch" and its close button closes it, so the
   * back arrow and the H1 go (docs/VISUAL_AUDIT.md 2.10). */
  export let embedded = false;

  const KIND_ICONS = { images: "#i-image", media: "#i-waveform", data: "#i-table" } as const;
  const KINDS: BatchKind[] = ["images", "media", "data"];

  type Stage = "setup" | "running" | "results";

  let activeKind: BatchKind | null = kind;
  let files: BatchItem[] = [];
  let destination = "";
  let destinationRef = "";
  let stage: Stage = "setup";
  let busy = false;
  let canceling = false;
  let controller: AbortController | null = null;
  let progress: number | null = null;
  let progressLabel = "";
  let progressIndex = 0;
  let progressTotal = 0;
  let error = "";
  let results: BatchOutcome[] = [];
  let storedOpen = false;
  let stored: BatchItem[] = [];
  let storedChosen = new Set<string>();
  /** Bytes of each queued source, kept for the before → after summary. */
  let sourceSizes = new Map<string, number>();
  let canceled = false;

  let imageOperation: BatchImageOperation = "resize";
  let imageResizeMode: "pixels" | "percent" = "pixels";
  let imageWidth = 1920;
  let imageHeight = 1080;
  let imagePercent = 50;
  let imagePreserve = true;
  let imageAllowUpscale = false;
  let imageFormat = "source";
  let imageQuality = 82;
  let imageQuarterTurns = 1;
  let imageFlipH = false;
  let imageFlipV = false;

  let mediaOperation: BatchMediaOperation = "compress";
  let compressQuality: BatchMediaQuality = "balanced";
  let compressMaxHeight: "source" | "1080" | "720" | "480" = "source";
  let compressAudioBitrate = 160;
  let mediaResizeMode: "pixels" | "percent" = "percent";
  let mediaResizeWidth = 1280;
  let mediaResizeHeight = 720;
  let mediaResizePercent = 50;
  let mediaResizePreserve = true;
  let mediaResizeAllowUpscale = false;
  let rotateQuarterTurns = 1;
  let rotateFlipH = false;
  let rotateFlipV = false;
  let speedFactor = 2;
  let convertFormat = "mp4";
  let dataOperation: DataBatchOperation = "utf8";

  $: imageCount = files.filter((file) => file.kind === "image").length;
  $: mediaCount = files.filter((file) => file.kind === "media").length;
  $: dataCount = files.filter((file) => file.kind === "data").length;
  $: visibleFiles = activeKind ? files.filter((file) => file.kind === ITEM_KIND[activeKind!]) : files;
  $: sourceBytes = visibleFiles.reduce((total, file) => total + file.bytes, 0);
  $: imageValid =
    imageOperation === "resize"
      ? imageResizeMode === "percent"
        ? imagePercent > 0
        : imageWidth > 0 || imageHeight > 0
      : imageOperation === "rotate"
        ? imageQuarterTurns % 4 !== 0 || imageFlipH || imageFlipV
        : imageOperation === "strip" || imageFormat.length > 0;
  $: mediaValid =
    mediaOperation === "resize"
      ? mediaResizeMode === "percent"
        ? mediaResizePercent > 0
        : mediaResizeWidth > 0 || mediaResizeHeight > 0
      : mediaOperation === "speed"
        ? speedFactor > 0
        : true;
  $: validOperation = activeKind === "images" ? imageValid : activeKind === "data" ? true : mediaValid;
  $: allAudio = activeKind === "media" && visibleFiles.length > 0 && visibleFiles.every((file) => isAudioName(file.name));
  // An all-audio queue converts to an audio format by default.
  $: if (allAudio && (convertFormat === "mp4" || convertFormat === "webm")) convertFormat = "mp3";
  // The listed values make this recompute when the operation or format changes.
  $: currentSettings = activeKind ? settingsFor(activeKind, imageOperation, imageFormat, mediaOperation, convertFormat, imageQuarterTurns, dataOperation) : null;
  $: jobLabel = currentSettings && visibleFiles.length ? batchJobLabel(currentSettings, visibleFiles) : "Start batch";
  $: nameExample = currentSettings ? batchNameExample(currentSettings, visibleFiles[0]?.name ?? (activeKind === "images" ? "photo.jpg" : activeKind === "data" ? "notes.txt" : "clip.mp4")) : "";
  $: isDefaultDestination = destinationRef === host.defaultDestination().ref;
  $: startEnabled =
    !busy &&
    stage === "setup" &&
    !!activeKind &&
    visibleFiles.length > 0 &&
    destinationRef.length > 0 &&
    validOperation;
  $: startReason = busy
    ? "A batch is running."
    : !activeKind
      ? "Choose what to batch."
      : !visibleFiles.length
        ? "Add at least one file."
        : !destinationRef
          ? "Choose where the new files go."
          : !validOperation
            ? "Finish the operation settings."
            : "";
  $: overallProgressLabel = !progressTotal
    ? progressLabel
    : progressLabel
      ? `${progressIndex + 1} of ${progressTotal} · ${progressLabel}`
      : `${progressIndex + 1} of ${progressTotal}`;
  $: written = results.filter((item) => !item.error && !item.skipped).length;
  $: skippedCount = results.filter((item) => item.skipped).length;
  $: failed = results.filter((item) => item.error).length;
  $: writtenResults = results.filter((item) => !item.error && !item.skipped);
  $: beforeBytes = writtenResults.reduce((total, item) => total + (sourceSizes.get(item.ref) ?? 0), 0);
  $: afterBytes = writtenResults.reduce((total, item) => total + item.bytes, 0);
  $: grewCount = writtenResults.filter((item) => item.bytes > (sourceSizes.get(item.ref) ?? Infinity)).length;
  $: sizeSummary = !writtenResults.length || !beforeBytes
    ? ""
    : afterBytes <= beforeBytes
      ? `${formatBytes(beforeBytes)} → ${formatBytes(afterBytes)} · saved ${formatBytes(beforeBytes - afterBytes)}`
      : `${formatBytes(beforeBytes)} → ${formatBytes(afterBytes)} · ${formatBytes(afterBytes - beforeBytes)} larger`;
  $: resultTitle = canceled
    ? "Batch canceled"
    : failed
      ? "Batch finished with errors"
      : "Batch complete";
  $: kindCounts = { images: imageCount, media: mediaCount, data: dataCount };
  $: liveState = stage === "running"
    ? canceling ? "Canceling…" : overallProgressLabel || "Preparing…"
    : stage === "results" ? resultTitle : startEnabled ? "Ready" : "";
  $: resultSummary = `${written} of ${results.length} files written${skippedCount ? ` · ${skippedCount} skipped` : ""}${failed ? ` · ${failed} failed` : ""}${canceled ? " · canceled" : ""}.`;

  let destroyed = false;
  let unguardClose: (() => void) | undefined;

  onMount(() => {
    restoreDestination();
    void initialize();
    unguardClose = host.guardClose?.(() => busy, host.notify);
  });

  onDestroy(() => {
    destroyed = true;
    unguardClose?.();
  });

  async function initialize() {
    if (seedPaths.length) {
      await addPaths(seedPaths);
    }
    if (!activeKind && files.length) {
      const kinds = new Set(files.map((file) => file.kind));
      if (kinds.size === 1) {
        activeKind = KIND_FOR_ITEM[[...kinds][0]];
      }
    }
  }

  function restoreDestination() {
    const fallback = host.defaultDestination();
    destination = fallback.label;
    destinationRef = fallback.ref;
    try {
      const saved = JSON.parse(localStorage.getItem(DESTINATION_KEY) ?? "null") as BatchDestination | null;
      if (saved?.ref && saved.label) {
        destination = saved.label;
        destinationRef = saved.ref;
      }
    } catch {
      // A damaged saved choice falls back to the default.
    }
  }

  function rememberDestination(choice: BatchDestination) {
    destination = choice.label;
    destinationRef = choice.ref;
    try {
      // A browser folder can't be reopened later, so only the default is remembered there.
      const lasting = !choice.ref.startsWith("web-destination");
      localStorage.setItem(DESTINATION_KEY, JSON.stringify(lasting ? choice : host.defaultDestination()));
    } catch {
      // Private browsing: the choice lasts for this window only.
    }
  }

  function useDefaultDestination() {
    rememberDestination(host.defaultDestination());
  }

  async function openStored() {
    if (!host.listStored) return;
    stored = await host.listStored(activeKind);
    storedChosen = new Set();
    storedOpen = true;
  }

  async function addStored() {
    const refs = [...storedChosen];
    storedOpen = false;
    if (refs.length) await addPaths(refs);
  }

  function toggleStored(ref: string) {
    const next = new Set(storedChosen);
    if (next.has(ref)) next.delete(ref);
    else next.add(ref);
    storedChosen = next;
  }

  function addItems(items: BatchItem[]) {
    const existing = new Set(files.map((file) => file.ref));
    const incoming = items.filter((file) => !existing.has(file.ref));
    const accepted = activeKind ? incoming.filter((file) => file.kind === ITEM_KIND[activeKind!]) : incoming;
    const skipped = incoming.length - accepted.length;
    files = [...files, ...accepted];
    for (const file of accepted) sourceSizes.set(file.ref, file.bytes);
    if (skipped > 0) {
      host.notify(
        `${skipped} file${skipped === 1 ? "" : "s"} skipped: this batch takes ${activeKind ? KIND_WORDS[activeKind] : "other files"}.`,
      );
    }
  }

  /** Called by the parent window when files are dropped while this workspace is open. */
  export async function addPaths(refs: string[]) {
    const uniqueRefs = [...new Set(refs)];
    if (!uniqueRefs.length) return;
    try {
      const items = await host.resolveRefs(uniqueRefs);
      addItems(items);
      if (items.length < uniqueRefs.length) {
        const skipped = uniqueRefs.length - items.length;
        host.notify(
          `${skipped} file${skipped === 1 ? "" : "s"} skipped because the format is not supported in a batch.`,
        );
      }
      if (!activeKind) {
        const kinds = new Set(files.map((file) => file.kind));
        if (kinds.size === 1) {
          activeKind = KIND_FOR_ITEM[[...kinds][0]];
        }
      }
    } catch {
      host.notify("Those files could not be read.");
    }
  }

  async function addFiles() {
    if (busy) return;
    try {
      const items = await host.pickFiles(activeKind);
      addItems(items);
    } catch {
      host.notify("The file dialog could not open.");
    }
  }

  async function addFolder() {
    if (busy) return;
    try {
      const scan = await host.scanFolder(activeKind);
      if (!scan.items.length) {
        if (!scan.tooLarge) {
          host.notify(`No ${activeKind ? KIND_WORDS[activeKind] : "supported files"} were found in that folder.`);
        }
        return;
      }
      addItems(scan.items);
      if (scan.truncated) {
        host.notify("The folder was too large; only the first 2,000 files were added.");
      }
      if (scan.skipped > 0) {
        host.notify(
          `${scan.skipped} unsupported file${scan.skipped === 1 ? "" : "s"} skipped.`,
        );
      }
      if (!activeKind) {
        const kinds = new Set(files.map((file) => file.kind));
        if (kinds.size === 1) {
          activeKind = KIND_FOR_ITEM[[...kinds][0]];
        }
      }
    } catch {
      host.notify("That folder could not be read.");
    }
  }

  function chooseKind(next: BatchKind) {
    if (busy) return;
    if (files.length && activeKind && next !== activeKind) {
      host.notify("Clear the queue before switching to another kind of batch.");
      return;
    }
    activeKind = next;
    if (files.length) {
      const filtered = files.filter((file) => file.kind === ITEM_KIND[next]);
      if (filtered.length !== files.length) {
        host.notify(
          `${files.length - filtered.length} file${files.length - filtered.length === 1 ? "" : "s"} removed for this batch type.`,
        );
      }
      files = filtered;
    }
  }

  function removeFile(ref: string) {
    if (busy) return;
    files = files.filter((file) => file.ref !== ref);
  }

  function clearFiles() {
    if (busy) return;
    files = [];
    results = [];
    canceled = false;
    error = "";
    stage = "setup";
  }

  async function chooseDestination() {
    if (busy) return;
    try {
      const selected: BatchDestination | null = await host.chooseDestination();
      if (selected) rememberDestination(selected);
    } catch {
      host.notify("The folder dialog could not open.");
    }
  }

  function settings(): BatchSettings {
    return settingsFor(activeKind as BatchKind);
  }

  function settingsFor(kind: BatchKind, ..._watched: unknown[]): BatchSettings {
    return {
      kind,
      destinationRef,
      images: {
        operation: imageOperation,
        resizeMode: imageResizeMode,
        width: imageWidth,
        height: imageHeight,
        percent: imagePercent,
        preserve: imagePreserve,
        allowUpscale: imageAllowUpscale,
        format: imageFormat,
        quality: imageQuality,
        quarterTurns: imageQuarterTurns,
        flipH: imageFlipH,
        flipV: imageFlipV,
      },
      media: {
        operation: mediaOperation,
        quality: compressQuality,
        maxHeight: compressMaxHeight,
        audioBitrate: compressAudioBitrate,
        resizeMode: mediaResizeMode,
        width: mediaResizeWidth,
        height: mediaResizeHeight,
        percent: mediaResizePercent,
        preserve: mediaResizePreserve,
        allowUpscale: mediaResizeAllowUpscale,
        quarterTurns: rotateQuarterTurns,
        flipH: rotateFlipH,
        flipV: rotateFlipV,
        speed: speedFactor,
        format: convertFormat,
      },
      data: { operation: dataOperation },
    };
  }

  async function startBatch() {
    if (!startEnabled || !activeKind || busy) return;
    busy = true;
    canceling = false;
    stage = "running";
    results = [];
    error = "";
    canceled = false;
    progress = 0;
    progressLabel = "";
    progressIndex = 0;
    progressTotal = visibleFiles.length;
    controller = new AbortController();
    onBusyChange(true);
    try {
      const outcome = await host.run(visibleFiles, settings(), {
        signal: controller.signal,
        onProgress: (percent, label, index, total) => {
          progress = percent;
          progressLabel = label;
          progressIndex = index;
          progressTotal = total;
        },
      });
      results = outcome.results;
      canceled = outcome.canceled;
      stage = "results";
      host.notify(formatBatchSummary(results, canceled));
    } catch (caught) {
      error = caught instanceof Error ? caught.message : "The batch could not be completed.";
      stage = "setup";
      host.notify(error);
    } finally {
      busy = false;
      canceling = false;
      onBusyChange(false);
      controller = null;
      progress = null;
    }
  }

  function cancelBatch() {
    if (!controller || canceling) return;
    canceling = true;
    controller.abort();
    host.notify("Canceling the batch…");
  }

  function retryFailed() {
    if (busy) return;
    const failedSources = new Set(
      results.filter((item) => item.error).map((item) => item.ref),
    );
    files = files.filter((file) => failedSources.has(file.ref));
    results = [];
    canceled = false;
    error = "";
    stage = "setup";
  }

  function newBatch() {
    clearFiles();
    sourceSizes = new Map();
  }

  async function act(action: (() => Promise<void>) | undefined) {
    if (!action) return;
    try {
      await action();
    } catch (err) {
      host.notify(typeof err === "string" ? err : err instanceof Error ? err.message : "That didn't work.");
    }
  }

  function startAnother() {
    results = [];
    canceled = false;
    error = "";
    stage = "setup";
  }
</script>

<section class="batchworkspace">
  <!-- In a desk window the title bar already names Batch, and the landing screen
       has its own heading, so the band only appears once there are tabs to show. -->
  {#if !embedded || activeKind}
  <header class="batchhead">
    <div class="batchhead-main">
      {#if !embedded}
        <button
          class="batchback"
          type="button"
          aria-label="Back to Home"
          disabled={busy}
          onclick={onHome}
        >
          <svg class="ico" viewBox="0 0 24 24"><use href="#i-back" /></svg>
        </button>
      {/if}
      <div>
        {#if !embedded}<h1>Batch</h1>{/if}
        <p>One setting, many files. Originals stay untouched.</p>
      </div>
    </div>
    {#if activeKind}
      <div class="seg-group batchtabs" role="tablist" aria-label="Batch type">
        {#each KINDS as tabKind}
          <button
            type="button"
            role="tab"
            aria-selected={activeKind === tabKind}
            aria-label={`${KIND_TITLES[tabKind]}, ${kindCounts[tabKind]}`}
            title={KIND_TITLES[tabKind]}
            disabled={busy}
            onclick={() => chooseKind(tabKind)}
          >
            <svg aria-hidden="true" class="ico" viewBox="0 0 24 24"><use href={KIND_ICONS[tabKind]} /></svg>
            <span class="tab-label">{KIND_TITLES[tabKind]}</span>
            <span class="tab-count">{kindCounts[tabKind]}</span>
          </button>
        {/each}
      </div>
    {/if}
  </header>
  {/if}

  {#if !activeKind}
    <div class="batchchooser">
      <div class="batchchooser-head">
        <h2>What do you want to batch?</h2>
        <p>Batch takes images, video and audio, or text and spreadsheets. Choose one, then add files or a folder.</p>
      </div>
      <div class="batchchoices">
        <button class="batchchoice" type="button" onclick={() => chooseKind("images")}>
          <span class="batchchoice-icon"><svg class="ico" viewBox="0 0 24 24"><use href="#i-image" /></svg></span>
          <span class="batchchoice-main">
            <b>Images</b>
            <span>Resize, compress, convert, rotate or strip metadata from photos and graphics. {imageCount ? `${imageCount} in the queue.` : "Nothing added yet."}</span>
          </span>
          <svg class="ico" viewBox="0 0 24 24"><use href="#i-arrow-right" /></svg>
        </button>
        <button class="batchchoice" type="button" onclick={() => chooseKind("media")}>
          <span class="batchchoice-icon"><svg class="ico" viewBox="0 0 24 24"><use href="#i-waveform" /></svg></span>
          <span class="batchchoice-main">
            <b>Video & audio</b>
            <span>Compress, resize, rotate, change speed or convert audio and video. {mediaCount ? `${mediaCount} in the queue.` : "Nothing added yet."}</span>
          </span>
          <svg class="ico" viewBox="0 0 24 24"><use href="#i-arrow-right" /></svg>
        </button>
        <button class="batchchoice" type="button" onclick={() => chooseKind("data")}>
          <span class="batchchoice-icon"><svg class="ico" viewBox="0 0 24 24"><use href="#i-table" /></svg></span>
          <span class="batchchoice-main">
            <b>Text & spreadsheets</b>
            <span>Convert to UTF-8, change line endings, trim spaces, pretty-print JSON or convert CSV to TSV, JSON or XLSX. {dataCount ? `${dataCount} in the queue.` : "Nothing added yet."}</span>
          </span>
          <svg class="ico" viewBox="0 0 24 24"><use href="#i-arrow-right" /></svg>
        </button>
      </div>
      <div class="batchchooser-drop">
        <span>Or add files now and choose the kind after. You can also drop files or a folder on this window.</span>
        <span class="batchchooser-drop-actions">
          <button class="batchbtn" type="button" onclick={addFiles} disabled={busy}>Add Files…</button>
          <button class="batchbtn" type="button" onclick={addFolder} disabled={busy}>Add Folder…</button>
        </span>
      </div>
    </div>
  {:else if stage === "results"}
    <div class="batchresults">
      <div class="batchresults-head">
        <div>
          <h2>{resultTitle}</h2>
          <p>{resultSummary}{sizeSummary ? ` ${sizeSummary}.` : ""}</p>
          {#if grewCount}
            <p class="batchgrew">{grewCount} file{grewCount === 1 ? " is" : "s are"} larger than the original.</p>
          {/if}
        </div>
        <div class="batchresults-actions">
          {#if writtenResults.length && host.revealAll}
            <button class="batchbtn" type="button" onclick={() => void act(() => host.revealAll!(writtenResults))}>{host.revealLabel === "Show in Finder" ? "Show All in Finder" : `${host.revealLabel ?? "Show"} (all)`}</button>
          {/if}
          {#if writtenResults.some((item) => item.output) && host.downloadAll}
            <button class="batchbtn" type="button" onclick={() => void act(() => host.downloadAll!(writtenResults))}>Download All (.zip)</button>
          {/if}
          {#if failed}
            <button class="batchbtn" type="button" onclick={retryFailed}>Retry Failed</button>
          {/if}
        </div>
      </div>
      {#if results.length}
        <div class="batchtable-wrap">
          <table class="batchtable">
            <thead>
              <tr>
                <th>File</th>
                <th>Status</th>
                <th>Output</th>
                <th>Details</th>
                <th><span class="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {#each results as item}
                {@const before = sourceSizes.get(item.ref) ?? 0}
                <tr class:failed={!!item.error}>
                  <td class="batchfilecell" title={item.source}>{item.source}</td>
                  <td>
                    <span class="batchstatus" class:ok={!item.error && !item.skipped} class:bad={!!item.error}>
                      {item.error ? "Failed" : item.skipped ? "Skipped" : "Written"}
                    </span>
                  </td>
                  <td class="batchoutput" title={item.error ? "" : item.output ?? item.destination ?? ""}>
                    {item.destination && !item.error ? item.destination : "—"}
                  </td>
                  <td class="batchdetail">
                    {#if item.error}
                      {item.error}
                    {:else if item.skipped}
                      {item.message ? `${item.message}.` : "Nothing to change."}
                    {:else}
                      {item.message ? `${item.message} · ` : ""}{before ? `${formatBytes(before)} → ` : ""}{formatBytes(item.bytes)}
                      {#if before && item.bytes > before}<span class="batchgrew"> · larger</span>{/if}
                      {#if item.width && item.height} · {item.width} × {item.height}{/if}
                      {#if item.duration > 0} · {formatTimecode(item.duration)}{/if}
                    {/if}
                  </td>
                  <td class="batchrowactions">
                    {#if !item.error && item.output}
                      {#if host.openOutput}<button class="batchlink" type="button" onclick={() => void act(() => host.openOutput!(item))}>Open</button>{/if}
                      {#if host.revealOutput}<button class="batchlink" type="button" onclick={() => void act(() => host.revealOutput!(item))}>{host.revealLabel ?? "Show"}</button>{/if}
                      {#if host.downloadOutput}<button class="batchlink" type="button" onclick={() => void act(() => host.downloadOutput!(item))}>Download</button>{/if}
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        <p class="batchempty">No files were written.</p>
      {/if}
      <footer class="batchaction">
        <div class="batchaction-summary">
          <span>{isDefaultDestination ? destination : `Saved in ${destination}`}</span>
        </div>
        <div class="batchaction-buttons">
          <button class="batchbtn" type="button" onclick={startAnother} title="Keeps this queue. Running again writes new copies; it doesn't replace these.">Change Settings and Run Again</button>
          <button class="batchbtn" type="button" onclick={newBatch}>New Batch</button>
          <button class="batchbtn primary" type="button" onclick={onHome}>Done</button>
        </div>
      </footer>
    </div>
  {:else}
    <div class="batchbody">
      <section class="batchleft" aria-label="Batch files">
        <div class="batchdrop">
          <span class="batchdrop-icon"><svg class="ico" viewBox="0 0 24 24"><use href="#i-plus" /></svg></span>
          <div class="batchdrop-copy">
            <b>Add {activeKind ? KIND_WORDS[activeKind] : "files"} to this batch</b>
            <span>Drop files or a folder on the window, or choose them here.</span>
          </div>
          <div class="batchdrop-actions">
            <button class="batchbtn" type="button" onclick={addFiles} disabled={busy}>Add Files…</button>
            <button class="batchbtn" type="button" onclick={addFolder} disabled={busy}>Add Folder…</button>
            {#if host.listStored}
              <button class="batchbtn" type="button" onclick={() => void openStored()} disabled={busy}>Add from Files…</button>
            {/if}
          </div>
        </div>

        {#if storedOpen}
          <div class="batchstored" role="dialog" aria-label="Add from Files">
            {#if stored.length}
              <ul>
                {#each stored as item}
                  <li>
                    <label class="bcheck">
                      <input type="checkbox" checked={storedChosen.has(item.ref)} onchange={() => toggleStored(item.ref)} />
                      <span class="batchfile-name">{item.name}</span>
                      <span class="batchfile-size">{formatBytes(item.bytes)}</span>
                    </label>
                  </li>
                {/each}
              </ul>
            {:else}
              <p class="batchempty">Files has no {activeKind ? KIND_WORDS[activeKind] : "supported files"} yet.</p>
            {/if}
            <div class="batchstored-actions">
              <button class="batchbtn" type="button" onclick={() => (storedOpen = false)}>Cancel</button>
              <button class="batchbtn primary" type="button" onclick={() => void addStored()} disabled={!storedChosen.size}>Add {storedChosen.size || ""}</button>
            </div>
          </div>
        {/if}

        <div class="batchqueuehead">
          <div>
            <h2>{activeKind ? KIND_TITLES[activeKind] : "Files"}</h2>
            <span>{visibleFiles.length} file{visibleFiles.length === 1 ? "" : "s"}{sourceBytes ? ` · ${formatBytes(sourceBytes)}` : ""}</span>
          </div>
          <button class="batchlink" type="button" onclick={clearFiles} disabled={busy || !visibleFiles.length}>Clear</button>
        </div>

        {#if visibleFiles.length}
          <ul class="batchlist">
            {#each visibleFiles as file}
              <li>
                <span class="batchfile-icon">
                  <svg class="ico" viewBox="0 0 24 24">
                    <use href={file.kind === "image" ? "#i-file-image" : file.kind === "data" ? "#i-file-text" : "#i-file-audio"} />
                  </svg>
                </span>
                <span class="batchfile-name" title={file.ref}>{file.name}</span>
                <span class="batchfile-size">{file.bytes ? formatBytes(file.bytes) : ""}</span>
                <button
                  class="batchremove"
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  disabled={busy}
                  onclick={() => removeFile(file.ref)}
                >
                  <svg class="ico" viewBox="0 0 24 24"><use href="#i-close" /></svg>
                </button>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="batchempty">No files yet. Add files or drop a folder anywhere on this window.</p>
        {/if}
      </section>

      <aside class="batchright" aria-label="Batch settings">
        <section class="batchsection">
          <h2>Operation</h2>
          {#if activeKind === "data"}
            <label class="bfield"><span>Change</span>
              <select bind:value={dataOperation} disabled={busy} aria-label="Change">
                {#each DATA_GROUPS as [group, values]}
                  <optgroup label={group}>
                    {#each values as value}<option {value}>{dataOperationInfo(value).label}</option>{/each}
                  </optgroup>
                {/each}
              </select>
            </label>
            <p class="batchhint">{dataOperationInfo(dataOperation).hint}</p>
          {:else if activeKind === "images"}
            <div class="seg-group batchops" role="group" aria-label="Image operation">
              {#each [
                ["resize", "Resize"],
                ["convert", "Convert"],
                ["rotate", "Rotate"],
                ["strip", "Strip metadata"],
              ] as [value, label]}
                <button
                  type="button"
                  aria-pressed={imageOperation === value}
                  disabled={busy}
                  onclick={() => (imageOperation = value as BatchImageOperation)}
                >{label}</button>
              {/each}
            </div>

            {#if imageOperation === "resize"}
              <div class="seg-group batchseg" role="group" aria-label="Resize mode">
                <button type="button" aria-pressed={imageResizeMode === "pixels"} disabled={busy} onclick={() => (imageResizeMode = "pixels")}>Pixels</button>
                <button type="button" aria-pressed={imageResizeMode === "percent"} disabled={busy} onclick={() => (imageResizeMode = "percent")}>Percent</button>
              </div>
              {#if imageResizeMode === "pixels"}
                <div class="batchtwo">
                  <label class="bfield"><span>Width</span><input type="number" min="1" bind:value={imageWidth} disabled={busy} /></label>
                  <label class="bfield"><span>Height</span><input type="number" min="1" bind:value={imageHeight} disabled={busy} /></label>
                </div>
              {:else}
                <label class="bfield"><span>Scale (%)</span><input type="number" min="1" max="1000" bind:value={imagePercent} disabled={busy} /></label>
              {/if}
              <label class="bcheck"><input type="checkbox" bind:checked={imagePreserve} disabled={busy} />Keep proportions</label>
              <label class="bcheck"><input type="checkbox" bind:checked={imageAllowUpscale} disabled={busy} />Allow upscaling</label>
              <p class="batchhint">{imagePreserve ? "Images fit inside the width and height you set." : "Images are resized to the exact width and height."}</p>
            {:else if imageOperation === "rotate"}
              <label class="bfield"><span>Rotation</span>
                <select bind:value={imageQuarterTurns} disabled={busy}>
                  <option value={1}>90° right</option>
                  <option value={3}>90° left</option>
                  <option value={2}>180°</option>
                  <option value={0}>No quarter turn</option>
                </select>
              </label>
              <label class="bcheck"><input type="checkbox" bind:checked={imageFlipH} disabled={busy} />Flip horizontally</label>
              <label class="bcheck"><input type="checkbox" bind:checked={imageFlipV} disabled={busy} />Flip vertically</label>
              <p class="batchhint">Each image keeps its format. JPEG, WebP and AVIF are saved again at {imageQuality}% quality.</p>
            {:else if imageOperation === "strip"}
              <p class="batchhint">Removes camera details, dates and location (EXIF), editing history (XMP), captions and comments. The picture, its orientation and the color profile aren't changed. Works on JPEG, PNG, WebP and GIF; other images are listed as skipped.</p>
            {:else}
              <label class="bfield"><span>Format</span>
                <select bind:value={imageFormat} disabled={busy}>
                  <option value="source">Keep original</option>
                  <option value="png">PNG</option>
                  <option value="jpeg">JPEG</option>
                  <option value="webp">WebP</option>
                  <option value="avif">AVIF</option>
                  <option value="bmp">BMP</option>
                  <option value="tiff">TIFF</option>
                </select>
              </label>
              {#if ["source", "jpeg", "webp", "avif"].includes(imageFormat)}
                <label class="bfield"><span>Quality <em>{imageQuality}%</em></span>
                  <input type="range" min="1" max="100" bind:value={imageQuality} disabled={busy} style:--range-progress={`${((imageQuality - 1) / 99) * 100}%`} />
                </label>
              {/if}
              <p class="batchhint">{["png", "bmp", "tiff"].includes(imageFormat) ? "PNG, TIFF and BMP are lossless, so files can get larger. Choose JPEG, WebP or AVIF to make them smaller." : "Lower quality makes smaller files. HEIC and SVG become PNG when keeping the original."}</p>
            {/if}
          {:else}
            <div class="seg-group batchops" role="group" aria-label="Media operation">
              {#each [
                ["compress", "Compress"],
                ["resize", "Resize"],
                ["rotate", "Rotate"],
                ["speed", "Speed"],
                ["convert", "Convert"],
              ] as [value, label]}
                <button
                  type="button"
                  aria-pressed={mediaOperation === value}
                  disabled={busy}
                  onclick={() => (mediaOperation = value as BatchMediaOperation)}
                >{label}</button>
              {/each}
            </div>

            {#if mediaOperation === "compress"}
              <div class="batchtwo">
                <label class="bfield"><span>Quality</span>
                  <select bind:value={compressQuality} disabled={busy}>
                    <option value="smaller">Smaller file</option>
                    <option value="balanced">Balanced</option>
                    <option value="better">Best quality</option>
                  </select>
                </label>
                <label class="bfield"><span>Max height</span>
                  <select bind:value={compressMaxHeight} disabled={busy}>
                    <option value="source">Keep original</option>
                    <option value="1080">1080p (Full HD)</option>
                    <option value="720">720p (HD)</option>
                    <option value="480">480p (SD)</option>
                  </select>
                </label>
              </div>
              <label class="bfield"><span>Audio bitrate</span>
                <select bind:value={compressAudioBitrate} disabled={busy}>
                  <option value={128}>128 kbps</option>
                  <option value={160}>160 kbps</option>
                  <option value={192}>192 kbps</option>
                </select>
              </label>
            {:else if mediaOperation === "resize"}
              <div class="seg-group batchseg" role="group" aria-label="Resize mode">
                <button type="button" aria-pressed={mediaResizeMode === "pixels"} disabled={busy} onclick={() => (mediaResizeMode = "pixels")}>Pixels</button>
                <button type="button" aria-pressed={mediaResizeMode === "percent"} disabled={busy} onclick={() => (mediaResizeMode = "percent")}>Percent</button>
              </div>
              {#if mediaResizeMode === "pixels"}
                <div class="batchtwo">
                  <label class="bfield"><span>Width</span><input type="number" min="2" step="2" bind:value={mediaResizeWidth} disabled={busy} /></label>
                  <label class="bfield"><span>Height</span><input type="number" min="2" step="2" bind:value={mediaResizeHeight} disabled={busy} /></label>
                </div>
              {:else}
                <label class="bfield"><span>Scale (%)</span><input type="number" min="1" max="1000" bind:value={mediaResizePercent} disabled={busy} /></label>
              {/if}
              <label class="bcheck"><input type="checkbox" bind:checked={mediaResizePreserve} disabled={busy} />Keep proportions</label>
              <label class="bcheck"><input type="checkbox" bind:checked={mediaResizeAllowUpscale} disabled={busy} />Allow upscaling</label>
              <p class="batchhint">Resize is video-only; audio files are reported as skipped.</p>
            {:else if mediaOperation === "rotate"}
              <label class="bfield"><span>Rotation</span>
                <select bind:value={rotateQuarterTurns} disabled={busy}>
                  <option value={1}>90° right</option>
                  <option value={3}>90° left</option>
                  <option value={2}>180°</option>
                  <option value={0}>No quarter turn</option>
                </select>
              </label>
              <label class="bcheck"><input type="checkbox" bind:checked={rotateFlipH} disabled={busy} />Flip horizontally</label>
              <label class="bcheck"><input type="checkbox" bind:checked={rotateFlipV} disabled={busy} />Flip vertically</label>
              <p class="batchhint">Rotate is video-only; audio files are reported as skipped.</p>
            {:else if mediaOperation === "speed"}
              <label class="bfield"><span>Speed</span>
                <select bind:value={speedFactor} disabled={busy}>
                  <option value={0.25}>0.25×</option>
                  <option value={0.5}>0.5×</option>
                  <option value={1}>1×</option>
                  <option value={1.5}>1.5×</option>
                  <option value={2}>2×</option>
                  <option value={4}>4×</option>
                </select>
              </label>
              <p class="batchhint">Pitch is preserved. Video and audio are both supported.</p>
            {:else}
              <label class="bfield"><span>Format</span>
                <select bind:value={convertFormat} disabled={busy}>
                  <option value="mp4">MP4 · H.264</option>
                  <option value="webm">WebM · VP9</option>
                  <option value="mp3">MP3</option>
                  <option value="wav">WAV</option>
                </select>
              </label>
              <p class="batchhint">Use MP4/WebM for video, MP3/WAV for audio. Mismatched files are reported.</p>
            {/if}
          {/if}
        </section>

        <section class="batchsection">
          <h2>Output</h2>
          <div class="batchfolder">
            <span title={destination}>{destination}</span>
            <button class="batchlink" type="button" onclick={chooseDestination} disabled={busy}>Choose a Folder…</button>
          </div>
          {#if !isDefaultDestination}
            <button class="batchlink" type="button" onclick={useDefaultDestination} disabled={busy}>Use {host.defaultDestination().label.toLowerCase()} instead</button>
          {/if}
          <p class="batchhint">New files get a suffix: {nameExample}. Originals are never changed.</p>
        </section>
      </aside>
    </div>

    {#if stage === "running"}
      <div class="batchprogress" role="status" aria-live="polite">
        <div class="batchprogressline">
          <span>{canceling ? "Canceling…" : overallProgressLabel || "Preparing…"}</span>
          <b>{progress === null ? "" : `${Math.round(progress)}%`}</b>
          <button class="batchlink" type="button" onclick={cancelBatch} disabled={canceling}>Cancel</button>
        </div>
        <div class="batchbar" role="progressbar" aria-label="Batch progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={progress === null ? undefined : Math.round(progress)}>
          <i style:width={`${progress ?? 4}%`}></i>
        </div>
      </div>
    {/if}

    {#if error}<p class="batcherror" role="alert">{error}</p>{/if}

    <footer class="batchaction">
      <div class="batchaction-summary">
        {#if !showFooter}
          <b>{visibleFiles.length} file{visibleFiles.length === 1 ? "" : "s"}</b>
          <span>{visibleFiles.length ? formatBytes(sourceBytes) : "No files selected"}</span>
        {/if}
        {#if startReason}<span class="batchreason">{startReason}</span>{/if}
      </div>
      <div class="batchaction-buttons">
        <button class="batchbtn" type="button" onclick={onHome} disabled={busy}>Home</button>
        <button class="batchbtn primary" type="button" onclick={startBatch} disabled={!startEnabled}>
          {busy ? "Working…" : jobLabel}
        </button>
      </div>
    </footer>
  {/if}
</section>

{#if showFooter}
  <footer class="desk-window-footer statusbar">
    {#if activeKind}
      <span class="statusbar-cell">{visibleFiles.length} file{visibleFiles.length === 1 ? "" : "s"}</span>
      {#if sourceBytes}<span class="statusbar-cell">{formatBytes(sourceBytes)}</span>{/if}
      <span class="statusbar-cell ws-foot-opt" title={destination}>{isDefaultDestination ? destination : `Saved in ${destination}`}</span>
    {:else}
      <span class="statusbar-cell">{files.length} file{files.length === 1 ? "" : "s"}</span>
    {/if}
    <span class="statusbar-end">
      {activeKind ? liveState : "Choose what to batch"}{#if stage === "running" && progress !== null} · {Math.round(progress)}%{/if}
    </span>
  </footer>
{/if}

<style>
  .batchgrew { color: var(--status-warning); }
  .batchrowactions { white-space: nowrap; text-align: right; }
  .batchrowactions .batchlink + .batchlink { margin-left: 10px; }
  .batchstored {
    margin: 10px 0;
    padding: 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
  }
  .batchstored ul { list-style: none; margin: 0 0 8px; padding: 0; max-height: 220px; overflow: auto; }
  .batchstored li .bcheck { display: flex; gap: 8px; align-items: center; }
  .batchstored-actions { display: flex; justify-content: flex-end; gap: 8px; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .batchworkspace {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-canvas);
    color: var(--text-primary);
  }
  .batchhead {
    flex: none;
    display: flex;
    align-items: center;
    gap: 18px;
    padding: 16px 24px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-surface);
  }
  .batchhead-main {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .batchback {
    width: var(--control-md);
    height: var(--control-md);
    display: grid;
    place-items: center;
    flex: none;
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }
  .batchback:hover:not(:disabled) { background: var(--bg-subtle); color: var(--text-primary); }
  .batchback:disabled { opacity: 0.4; cursor: default; }
  .batchhead h1 { margin: 0 0 2px; font-size: var(--text-xl); font-weight: 500; letter-spacing: -0.2px; }
  .batchhead p { margin: 0; font-size: var(--text-xs); color: var(--text-secondary); }
  .batchtabs { margin-left: auto; }
  .batchtabs .ico { width: 14px; height: 14px; }
  .batchtabs .tab-count { color: var(--text-secondary); font-weight: 400; font-variant-numeric: tabular-nums; }
  .batchchooser {
    flex: 1;
    overflow: auto;
    padding: 48px 24px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    gap: 20px;
  }
  .batchchooser-head { width: min(760px, 100%); text-align: center; }
  .batchchooser-head h2 { margin: 0 0 6px; font-size: var(--text-lg); font-weight: 500; }
  .batchchooser-head p { margin: 0; color: var(--text-secondary); font-size: var(--text-sm); }
  .batchchoices { display: grid; grid-template-columns: 1fr; gap: 10px; width: min(640px, 100%); }
  .batchchoice {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    min-height: 92px;
    padding: 16px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
  }
  .batchchoice:hover { border-color: var(--border-strong); background: var(--bg-subtle); }
  .batchchoice-icon {
    width: 24px;
    height: 24px;
    margin-top: 1px;
    display: grid;
    place-items: center;
    flex: none;
    color: var(--action-primary);
  }
  .batchchoice-icon .ico { width: 21px; height: 21px; }
  .batchchoice-main { flex: 1; min-width: 0; }
  .batchchoice-main b { display: block; font-size: var(--text-base); font-weight: 500; }
  .batchchoice-main span { display: block; max-width: 60ch; margin-top: 3px; color: var(--text-secondary); font-size: var(--text-xs); line-height: 1.45; text-wrap: pretty; }
  .batchchoice > .ico { align-self: center; color: var(--text-secondary); }
  /* Landing drop zone: the files can come first, and pick the kind. */
  .batchchooser-drop {
    display: flex;
    align-items: center;
    gap: 16px;
    width: min(640px, 100%);
    padding: 16px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-panel);
    color: var(--text-secondary);
    font-size: var(--text-xs);
    line-height: 1.45;
  }
  .batchchooser-drop > span:first-child { flex: 1; min-width: 0; }
  .batchchooser-drop-actions { display: flex; gap: 6px; flex: none; }
  .batchbody {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 360px;
  }
  .batchleft { min-width: 0; overflow: auto; padding: 20px 24px 24px; }
  .batchright {
    min-width: 0;
    overflow: auto;
    padding: 20px;
    border-left: 1px solid var(--border-subtle);
    background: var(--bg-surface);
  }
  .batchdrop {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 16px;
    margin-bottom: 24px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
  }
  .batchdrop-icon {
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    flex: none;
    color: var(--text-secondary);
  }
  .batchdrop-copy { flex: 1; min-width: 0; }
  .batchdrop-copy b { display: block; font-size: var(--text-sm); font-weight: 500; }
  .batchdrop-copy span { display: block; margin-top: 2px; color: var(--text-secondary); font-size: var(--text-xs); }
  .batchdrop-actions { display: flex; gap: 6px; flex: none; }
  .batchqueuehead {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
  }
  .batchqueuehead h2, .batchsection h2 { margin: 0; font-size: var(--text-xs); font-weight: 500; color: var(--text-secondary); }
  .batchqueuehead span { display: block; margin-top: 3px; color: var(--text-secondary); font-size: var(--text-xs); }
  .batchlist {
    list-style: none;
    margin: 0;
    padding: 4px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
  }
  .batchlist li { display: flex; align-items: center; gap: 8px; padding: 8px 8px; border-radius: var(--radius-control); }
  .batchlist li:hover { background: var(--bg-subtle); }
  .batchfile-icon { display: inline-flex; flex: none; color: var(--text-secondary); }
  .batchfile-icon .ico { width: 16px; height: 16px; }
  .batchfile-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-xs); }
  .batchfile-size { flex: none; color: var(--text-secondary); font-size: var(--text-2xs); font-variant-numeric: tabular-nums; }
  .batchremove {
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    flex: none;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
  }
  .batchremove:hover:not(:disabled) { background: var(--bg-surface); color: var(--text-primary); }
  .batchremove .ico { width: 13px; height: 13px; }
  .batchremove:disabled { opacity: 0.4; cursor: default; }
  .batchempty { margin: 0; padding: 20px 8px; color: var(--text-secondary); font-size: var(--text-xs); }
  .batchsection { margin-bottom: 24px; }
  .batchsection h2 { margin-bottom: 8px; }
  .batchops, .batchseg { display: flex; width: 100%; margin-bottom: 8px; }
  .batchops > button, .batchseg > button { flex: 1 1 auto; padding: 0 8px; }
  .batchtwo { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .bfield { display: block; margin: 8px 0; }
  .bfield > span { display: block; margin-bottom: 4px; color: var(--text-secondary); font-size: var(--text-2xs); }
  .bfield > span em { float: right; font-style: normal; font-variant-numeric: tabular-nums; }
  .bfield input, .bfield select {
    width: 100%;
    height: var(--control-md);
    padding: 0 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: 400 var(--text-xs)/1.4 var(--font-ui);
    font-variant-numeric: tabular-nums;
  }
  .bfield input[type="range"] { height: 20px; padding: 0; border: 0; background: transparent; }
  .bfield input:disabled, .bfield select:disabled { background: var(--bg-subtle); color: var(--text-secondary); }
  .bcheck { display: flex; align-items: center; gap: 8px; margin: 8px 0; font-size: var(--text-xs); color: var(--text-primary); }
  .batchhint { margin: 8px 0 0; color: var(--text-secondary); font-size: var(--text-2xs); line-height: 1.5; }
  .batchfolder {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: var(--control-md);
    padding: 4px 8px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
  }
  .batchfolder span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); font-size: var(--text-xs); }
  .batchprogress { flex: none; padding: 9px 24px 10px; border-top: 1px solid var(--border-subtle); background: var(--bg-surface); }
  .batchprogressline { display: flex; align-items: center; gap: 8px; color: var(--text-secondary); font-size: var(--text-xs); }
  .batchprogressline span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .batchprogressline b { color: var(--text-primary); font-weight: 500; font-variant-numeric: tabular-nums; }
  .batchbar { height: 4px; margin-top: 8px; overflow: hidden; border-radius: var(--radius-pill); background: var(--border-subtle); }
  .batchbar i { display: block; height: 100%; background: var(--action-primary); transition: width 120ms linear; }
  .batcherror { flex: none; margin: 0; padding: 9px 24px; border-top: 1px solid var(--border-subtle); color: var(--status-danger); background: var(--status-danger-bg); font-size: var(--text-xs); }
  .batchaction {
    flex: none;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 24px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-surface);
  }
  .batchaction-summary { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 8px; color: var(--text-secondary); font-size: var(--text-xs); }
  .batchaction-summary b { color: var(--text-primary); font-weight: 500; }
  .batchreason { color: var(--text-secondary); }
  .batchaction-buttons { display: flex; gap: 8px; flex: none; }
  .batchbtn {
    height: var(--control-md);
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-xs);
    cursor: pointer;
    white-space: nowrap;
  }
  .batchbtn:hover:not(:disabled) { background: var(--bg-subtle); }
  .batchbtn.primary { border-color: var(--action-primary); background: var(--action-primary); color: var(--text-on-action); font-weight: 500; }
  .batchbtn.primary:hover:not(:disabled) { background: var(--action-primary-hover); border-color: var(--action-primary-hover); }
  .batchbtn:disabled { opacity: 0.45; cursor: default; }
  .batchlink {
    padding: 0;
    border: 0;
    background: none;
    /* Underlined text links use the text colour: the action blue is under 4.5:1 on dark surfaces. */
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-xs);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .batchlink:hover:not(:disabled) { color: var(--action-primary-hover); }
  .batchlink:disabled { color: var(--text-secondary); cursor: default; }
  .batchresults { flex: 1; min-height: 0; overflow: auto; padding: 22px 24px 24px; }
  .batchresults-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
  .batchresults-head h2 { margin: 0 0 4px; font-size: var(--text-lg); font-weight: 500; }
  .batchresults-head p { margin: 0; color: var(--text-secondary); font-size: var(--text-sm); }
  .batchresults-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
  .batchtable-wrap { border: 1px solid var(--border-subtle); border-radius: var(--radius-panel); overflow: auto; background: var(--bg-surface); }
  .batchtable { width: 100%; border-collapse: collapse; font-size: var(--text-xs); }
  .batchtable th {
    position: sticky;
    top: 0;
    padding: 9px 12px;
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-weight: 500;
    text-align: left;
    white-space: nowrap;
  }
  .batchtable td { padding: 9px 12px; vertical-align: top; }
  .batchtable tbody tr:hover:not(.failed) td { background: var(--bg-subtle); }
  .batchtable tr.failed td { background: var(--status-danger-bg); }
  .batchfilecell { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .batchoutput { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); }
  .batchdetail { color: var(--text-secondary); }
  .batchstatus { display: inline-flex; align-items: center; height: 20px; padding: 0 6px; border-radius: var(--radius-control); font-size: var(--text-2xs); font-weight: 500; white-space: nowrap; }
  .batchstatus.ok { background: var(--status-success-bg); color: var(--status-success); }
  .batchstatus.bad { background: var(--status-danger-bg); color: var(--status-danger); }
  /* Window widths (docs/VISUAL_AUDIT.md 2.3): compact stacks into one column. */
  @container workspace (max-width: 960px) {
    .batchhead { padding: 12px 16px; }
    .batchbody { grid-template-columns: minmax(0, 1fr); overflow: auto; }
    .batchleft, .batchright { overflow: visible; }
    .batchleft { padding: 16px; }
    .batchright { padding: 16px; border-left: 0; border-top: 1px solid var(--border-subtle); }
    .batchaction {
      position: sticky;
      bottom: 0;
      padding: 8px 16px;
    }
    .batchresults { padding: 16px; }
    .batchresults-head { flex-direction: column; }
    .batchresults-actions { justify-content: flex-start; }
    .batchdrop { flex-wrap: wrap; }
    .batchdrop-copy { flex: 1 1 200px; }
    .batchdrop-actions { flex-wrap: wrap; }
  }
  /* Narrow: tabs keep their icon and count; only the active one shows its name. */
  @container workspace (max-width: 600px) {
    .batchhead { flex-wrap: wrap; gap: 8px; padding: 8px 12px; }
    .batchtabs { width: 100%; margin-left: 0; }
    .batchtabs > button { flex: 1 1 auto; }
    .batchhead p { display: none; }
    .batchhead h1 { font-size: var(--text-lg); }
    .batchtabs > button[aria-selected="false"] .tab-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .batchchooser { padding: 24px 16px; justify-content: flex-start; }
    .batchchooser-drop { flex-direction: column; align-items: stretch; }
    .batchaction { flex-wrap: wrap; }
    .batchaction-buttons { width: 100%; justify-content: flex-end; }
  }
</style>
