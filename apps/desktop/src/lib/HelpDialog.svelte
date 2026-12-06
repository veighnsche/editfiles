<script lang="ts">
  import { onMount, tick } from "svelte";

  export let initialSection: "guide" | "shortcuts" | "limits" = "guide";
  export let isMac = true;
  export let onClose: () => void = () => {};
  export let onOpenFormats: () => void = () => {};

  let section: "guide" | "shortcuts" | "limits" = initialSection;
  let dialogEl: HTMLDivElement | undefined;

  $: mod = isMac ? "⌘" : "Ctrl+";

  const workspaces = [
    {
      name: "Page (PDF)",
      summary: "Render pages locally with selectable text and in-document search, navigate thumbnails, compress streams, combine multiple PDFs, split pages, extract page ranges, rotate pages, print, and export PDF, PNG, JPG or text.",
    },
    {
      name: "Canvas (Images)",
      summary: "Inspect and transform PNG, JPEG, WebP, AVIF, BMP, TIFF, GIF, ICO, SVG (rasterized) and HEIC (macOS). Supports resize, crop, rotate, flip, convert, compress, lossless metadata stripping (JPEG/PNG/WebP), undo/redo and reset. Use the Batch workspace for many files.",
    },
    {
      name: "Table",
      summary: "Open CSV, TSV, XLSX, XLS and ODS files with sheet tabs, edit cells in the grid, and save the active sheet as a new CSV file.",
    },
    {
      name: "Text",
      summary: "Edit plain text, Markdown, JSON, YAML, XML, HTML, CSS, JS, TS, Python, Rust and SQL files and save an edited copy.",
    },
    {
      name: "Media",
      summary: "Inspect audio and video with bundled ffmpeg, generate real waveforms, filmstrips and proxy previews, trim (fast copy or accurate), crop, resize, rotate, change speed, compress, extract audio/frames, make GIFs and convert. Use the Batch workspace for many files.",
    },
    {
      name: "Batch",
      summary: "Start a batch before opening a file. Queue images or media, choose one operation, pick an output folder, and run with per-file progress, cancel and results. Crop stays per file.",
    },
    {
      name: "Archive",
      summary: "List and safely extract ZIP, 7Z, TAR, TGZ, GZ and read-only RAR/RAR5 (via bundled libarchive) with path-traversal and symlink protection, and create new ZIP, 7Z, TAR, TAR.GZ and GZ archives.",
    },
    {
      name: "Generator",
      summary: "Create invoices, receipts, quotes and résumés with live Typst PDF preview, generate PNG/SVG QR codes, and export vCard 3.0 contact files.",
    },
    {
      name: "Inspector",
      summary: "Read-only text preview for DOCX, PPTX, ODT, ODP, EPUB and RTF, local font preview for TTF/OTF/WOFF/WOFF2, and honest boundaries for formats whose engines are not bundled.",
    },
  ];

  $: shortcuts = [
    { keys: `${mod}O`, action: "Open a file from this computer" },
    { keys: `${mod}S`, action: "Save or export a copy" },
    { keys: `${mod}P`, action: "Print active window" },
    { keys: `${mod}F`, action: "Find in the current PDF" },
    { keys: isMac ? "⇧⌘E" : "Ctrl+Shift+E", action: "Export a copy (PDF or Media)" },
    { keys: `${mod}Z`, action: "Undo last step" },
    { keys: isMac ? "⇧⌘Z" : "Ctrl+Shift+Z", action: "Redo last step" },
    { keys: `${mod}K`, action: "Open command palette" },
    { keys: `${mod}W`, action: "Close current window" },
    { keys: "F1", action: "Open this help sheet" },
    { keys: "← / →", action: "Previous / next page in PDF workspace" },
    { keys: "Space · I · O", action: "Play/pause, set In point, set Out point in Media" },
  ];

  const limits = [
    {
      topic: "Originals stay untouched",
      detail: "EditFiles refuses to overwrite the source file. Every edit writes a cached working copy or a new file at the destination you choose.",
    },
    {
      topic: "Local only",
      detail: "There is no account, telemetry, cloud upload or remote network runtime. Typst, ffmpeg and libarchive (bsdtar) are bundled inside the application.",
    },
    {
      topic: "Legacy & read-only formats",
      detail: "DOC and PPT require a headless LibreOffice engine and open with an honest read-only notice. RAR/RAR5 supports read-only listing and safe extraction via bundled libarchive (bsdtar); creating RAR archives is unsupported.",
    },
    {
      topic: "PDF boundaries",
      detail: "PDF forms, annotations, OCR and cryptographic digital signatures are not implemented yet. PDF compression re-saves compressed streams via lopdf and does not downsample embedded images. Password-protected PDFs are read-only.",
    },
    {
      topic: "Platform notes",
      detail: "macOS minimum is 14.4 (Apple Silicon). HEIC decoding uses macOS ImageIO and is currently macOS-only. Office documents open as read-only text previews rather than editable page layouts.",
    },
    {
      topic: "Media working copies",
      detail: "Applied media edits write cached H.264/AAC intermediates inside the app cache so you can undo and redo. Repeated re-encodes can compound generation loss; working copies are cleared when you close the window.",
    },
  ];

  onMount(async () => {
    await tick();
    dialogEl?.focus();
  });

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  }
</script>

<div class="help-scrim" role="presentation" onclick={onClose} onkeydown={onKeydown}>
  <div
    bind:this={dialogEl}
    class="help-dialog"
    role="dialog"
    aria-modal="true"
    aria-label="EditFiles help"
    tabindex="-1"
    onclick={(event) => event.stopPropagation()}
    onkeydown={onKeydown}
  >
    <header class="help-head">
      <div>
        <h2>EditFiles help</h2>
        <p>One window per file, local engines only. Everything stays on this computer.</p>
      </div>
      <button type="button" class="iconbtn" aria-label="Close help" onclick={onClose}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-close" /></svg>
      </button>
    </header>

    <div class="help-tabs" role="tablist" aria-label="Help sections">
      <button type="button" role="tab" aria-selected={section === "guide"} class:active={section === "guide"} onclick={() => (section = "guide")}>Workspaces</button>
      <button type="button" role="tab" aria-selected={section === "shortcuts"} class:active={section === "shortcuts"} onclick={() => (section = "shortcuts")}>Keyboard shortcuts</button>
      <button type="button" role="tab" aria-selected={section === "limits"} class:active={section === "limits"} onclick={() => (section = "limits")}>Known limits</button>
    </div>

    <div class="help-body">
      {#if section === "guide"}
        <dl class="help-list">
          {#each workspaces as workspace}
            <div class="help-item">
              <dt>{workspace.name}</dt>
              <dd>{workspace.summary}</dd>
            </div>
          {/each}
        </dl>
      {:else if section === "shortcuts"}
        <dl class="shortcut-list">
          {#each shortcuts as item}
            <div class="shortcut-row">
              <dt><kbd>{item.keys}</kbd></dt>
              <dd>{item.action}</dd>
            </div>
          {/each}
        </dl>
      {:else}
        <dl class="help-list">
          {#each limits as item}
            <div class="help-item">
              <dt>{item.topic}</dt>
              <dd>{item.detail}</dd>
            </div>
          {/each}
        </dl>
      {/if}
    </div>

    <footer class="help-foot">
      <button type="button" class="linkbtn" onclick={onOpenFormats}>See all 57 file types</button>
      <button type="button" class="btn2" onclick={onClose}>Close</button>
    </footer>
  </div>
</div>

<style>
  .help-scrim {
    position: fixed;
    inset: 0;
    z-index: 85;
    display: grid;
    place-items: center;
    padding: 24px;
    background: var(--scrim);
  }
  .help-dialog {
    width: min(720px, 94vw);
    max-height: min(720px, 90vh);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-dialog);
    background: var(--bg-surface);
    box-shadow: var(--shadow-float);
    color: var(--text-primary);
    outline: none;
  }
  .help-head {
    flex: none;
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 16px 16px 14px 20px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .help-head h2 {
    margin: 0 0 2px;
    font-size: var(--text-lg);
    font-weight: 500;
  }
  .help-head p {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .help-head .iconbtn {
    margin-left: auto;
  }
  .help-tabs {
    flex: none;
    display: flex;
    gap: 4px;
    padding: 0 16px;
    background: var(--bg-subtle);
    border-bottom: 1px solid var(--border-subtle);
  }
  .help-tabs button {
    position: relative;
    height: 38px;
    padding: 0 12px;
    border: 0;
    background: transparent;
    font: inherit;
    font-size: var(--text-sm);
    color: var(--text-secondary);
    cursor: pointer;
  }
  .help-tabs button:hover {
    color: var(--text-primary);
  }
  .help-tabs button.active {
    color: var(--text-primary);
    font-weight: 500;
  }
  .help-tabs button.active::after {
    content: "";
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 0;
    height: 2px;
    background: var(--action-primary);
  }
  .help-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 18px 20px 20px;
  }
  .help-list {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .help-item dt {
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--text-primary);
    margin-bottom: 2px;
  }
  .help-item dd {
    margin: 0;
    font-size: var(--text-sm);
    line-height: 1.55;
    color: var(--text-secondary);
  }
  .shortcut-list {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .shortcut-row {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 6px 8px;
    border-radius: var(--radius-control);
  }
  .shortcut-row:hover {
    background: var(--bg-subtle);
  }
  .shortcut-row dt {
    min-width: 140px;
    flex: none;
  }
  .shortcut-row kbd {
    display: inline-block;
    padding: 2px 7px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    font: 500 var(--text-xs)/1.4 var(--font-ui);
    color: var(--text-primary);
  }
  .shortcut-row dd {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }
  .help-foot {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 20px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-surface);
  }
  @media (max-width: 560px) {
    .help-scrim {
      padding: 12px;
    }
    .shortcut-row {
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
    }
    .shortcut-row dt {
      min-width: 0;
    }
  }
</style>
