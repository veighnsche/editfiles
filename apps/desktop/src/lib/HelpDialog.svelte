<script lang="ts">
  import { onMount, tick } from "svelte";
  import { ACTIONS, PLACES, WORKSPACE_NAMES } from "./vocabulary";

  export let initialSection: "guide" | "shortcuts" | "limits" = "guide";
  export let isMac = true;
  export let onClose: () => void = () => {};
  export let onOpenFormats: () => void = () => {};

  let section: "guide" | "shortcuts" | "limits" = initialSection;
  let dialogEl: HTMLDivElement | undefined;

  $: mod = isMac ? "⌘" : "Ctrl+";

  const workspaces = [
    {
      name: WORKSPACE_NAMES.pdf,
      summary: "Read pages with selectable text and search, go to a page, rotate, extract or split pages, compress, print, and export pages as PNG or the text as TXT. Combine PDFs… joins several into one.",
    },
    {
      name: WORKSPACE_NAMES.image,
      summary: "Open PNG, JPEG, WebP, AVIF, BMP, TIFF, GIF, ICO, SVG and HEIC (macOS). Resize, crop, rotate, flip, strip metadata and compress to a size you choose, with undo and redo. Hold Compare (or \\) to see the original. Export… writes another format. Use Batch for many files.",
    },
    {
      name: WORKSPACE_NAMES.table,
      summary: "Open CSV, TSV, XLSX, XLS and ODS files with sheet tabs. Edit cells with Enter, Tab and the arrow keys, add rows and columns, sort, find, and undo. CSV and TSV save in place; Export… writes any sheet as CSV. Transform cleans up (trim spaces, remove empty or duplicate rows, change case), reshapes (sort, filter, split or join columns, transpose), converts to XLSX, CSV, JSON, Markdown, HTML, SQL or PDF, appends, merges or splits files, and shows column statistics.",
    },
    {
      name: WORKSPACE_NAMES.text,
      summary: "Edit plain text, Markdown, JSON, YAML, XML, HTML, CSS, JavaScript, TypeScript, Python, Rust and SQL with Find and Replace (regular expressions too), line numbers and word counts. Saving keeps the file's encoding and line endings. Transform sorts and cleans up lines, changes case, encodes Base64 and URLs, and switches to UTF-8 or other line endings. JSON, YAML, XML and NDJSON can be validated, pretty-printed, minified and converted; Markdown has a preview and converts to an HTML page or PDF.",
    },
    {
      name: WORKSPACE_NAMES.media,
      summary: "Play video and audio, then trim, crop, resize, rotate, change speed, compress or remove the audio. Set In and Out to extract just that part as audio, a GIF or a new file, or save the current frame as PNG or JPEG. Use Batch for many files.",
    },
    {
      name: WORKSPACE_NAMES.batch,
      summary: "Add images, video and audio, or text and spreadsheet files, choose one operation and start. Text and spreadsheets can be converted to UTF-8 or other line endings, trimmed, pretty-printed, or turned from CSV into TSV, JSON or XLSX; files with nothing to change are skipped. New files go next to the originals unless you choose a folder, and each gets a suffix such as “photo-resized.jpg”. The originals are unchanged.",
    },
    {
      name: WORKSPACE_NAMES.archive,
      summary: "Open ZIP, 7Z, TAR, TGZ, GZ and RAR archives. Double-click a file to open it, or select files and Extract them into a folder named after the archive. Compress files… on Home makes a ZIP.",
    },
    {
      name: WORKSPACE_NAMES.generator,
      summary: "Start an invoice, receipt, quote, résumé or PDF document with a live preview, make PNG or SVG QR codes, and make contact cards (.vcf). Open it from New….",
    },
    {
      name: WORKSPACE_NAMES.document,
      summary: "Read the text of DOCX, PPTX, ODT, ODP, EPUB and RTF files, copy it or export it as plain text, or open the file in its own app. Older DOC and PPT files can't be opened yet.",
    },
    {
      name: WORKSPACE_NAMES.font,
      summary: "Preview TTF, OTF, WOFF and WOFF2 fonts with your own sample text, see their family, style, version and glyphs, and install them with Install Font.",
    },
  ];

  $: shortcuts = [
    { keys: `${mod}N`, action: ACTIONS.new },
    { keys: `${mod}O`, action: ACTIONS.open },
    { keys: `${mod}S`, action: ACTIONS.save },
    { keys: isMac ? "⇧⌘S" : "Ctrl+Shift+S", action: ACTIONS.saveCopy },
    { keys: isMac ? "⇧⌘E" : "Ctrl+Shift+E", action: ACTIONS.export },
    { keys: `${mod}P`, action: ACTIONS.print },
    { keys: `${mod}F`, action: `${ACTIONS.find} (G for the next match)` },
    { keys: isMac ? "⌥⌘F" : "Ctrl+Alt+F", action: ACTIONS.findReplace },
    { keys: isMac ? "⌥⌘G" : "Ctrl+Alt+G", action: "Go to Page…" },
    { keys: `${mod}Z`, action: ACTIONS.undo },
    { keys: isMac ? "⇧⌘Z" : "Ctrl+Shift+Z", action: ACTIONS.redo },
    { keys: `${mod}0 · ${mod}= · ${mod}- · ${mod}9`, action: "Actual size, zoom in, zoom out, zoom to fit" },
    { keys: `${mod}L · ${mod}R`, action: "Rotate left or right (PDF and Image)" },
    { keys: `${mod}K`, action: PLACES.search },
    { keys: `${mod}W`, action: ACTIONS.closeWindow },
    { keys: isMac ? "⇧⌘H" : "Ctrl+Shift+H", action: PLACES.home },
    { keys: `${mod},`, action: PLACES.settings },
    { keys: "F1", action: PLACES.help },
    { keys: "Space · I · O", action: "Play or pause, set the In point, set the Out point (Video & audio)" },
  ];

  const limits = [
    {
      topic: "Saving and the original",
      detail: "Save writes into the open file where its format allows. EditFiles keeps the version you opened for 7 days, so Revert to Original always works. Save a Copy… and Export… write new files next to the original.",
    },
    {
      topic: "Local only",
      detail: "There is no account, telemetry or upload. Everything EditFiles needs to read, convert and make files is built into the app.",
    },
    {
      topic: "Legacy & read-only formats",
      detail: "DOC and PPT open with a notice instead of their text for now. RAR archives can be opened and extracted but not made.",
    },
    {
      topic: "PDF boundaries",
      detail: "PDF forms, annotations, text recognition (OCR) and digital signatures aren't available yet. Compress tightens how a PDF is stored but doesn't shrink its images. Password-protected PDFs are read-only.",
    },
    {
      topic: "Platform notes",
      detail: "macOS minimum is 14.4 (Apple Silicon). HEIC decoding uses macOS ImageIO and is currently macOS-only. Office documents open as text to read, not as editable page layouts.",
    },
    {
      topic: "Transform",
      detail: "Edits run on the whole file, not only the rows shown, and each is one Undo step kept with Save. Convert to… writes a new file and leaves the open one as it was. Saving an XLSX, XLS or ODS file writes an XLSX with values only, after a one-time warning: formulas, formatting and charts are not kept.",
    },
    {
      topic: "Video and audio edits",
      detail: "Each edit makes a working copy so you can undo and redo. Many edits in a row can lower quality a little each time; the working copies are cleared when you close the window.",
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
        <p>One window per file. Everything stays on this computer.</p>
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
