<script lang="ts">
  import { onMount, tick } from "svelte";

  export let onClose: () => void = () => {};

  type FormatStatus = "full" | "text" | "macos" | "blocked";
  type FormatEntry = {
    ext: string;
    name: string;
    icon: string;
    color: string;
    workspace: string;
    detail: string;
    status: FormatStatus;
  };
  type FormatGroup = {
    group: string;
    items: FormatEntry[];
  };

  const GROUPS: FormatGroup[] = [
    {
      group: "Documents",
      items: [
        { ext: "PDF", name: "Portable document", icon: "#i-file-pdf", color: "var(--file-pdf)", workspace: "Page", detail: "Render, select text, compress, combine, split, extract, rotate, export", status: "full" },
        { ext: "DOCX", name: "Word document", icon: "#i-file-doc", color: "var(--file-doc)", workspace: "Inspector", detail: "Read-only text preview", status: "text" },
        { ext: "DOC", name: "Word 97–2003", icon: "#i-file-doc", color: "var(--file-doc)", workspace: "Inspector", detail: "Blocked — needs LibreOffice", status: "blocked" },
        { ext: "ODT", name: "OpenDocument text", icon: "#i-file-doc", color: "var(--file-doc)", workspace: "Inspector", detail: "Read-only text preview", status: "text" },
        { ext: "RTF", name: "Rich text", icon: "#i-file-doc", color: "var(--file-doc)", workspace: "Inspector", detail: "Read-only text preview", status: "text" },
        { ext: "TXT", name: "Plain text", icon: "#i-file-text", color: "var(--file-doc)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "MD", name: "Markdown", icon: "#i-file-text", color: "var(--file-doc)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "EPUB", name: "E-book", icon: "#i-book", color: "var(--file-doc)", workspace: "Inspector", detail: "Read-only text preview", status: "text" },
      ],
    },
    {
      group: "Spreadsheets and slides",
      items: [
        { ext: "XLSX", name: "Excel workbook", icon: "#i-file-xls", color: "var(--file-sheet)", workspace: "Table", detail: "View sheets, edit cells, save CSV", status: "full" },
        { ext: "XLS", name: "Excel 97–2003", icon: "#i-file-xls", color: "var(--file-sheet)", workspace: "Table", detail: "View sheets, edit cells, save CSV", status: "full" },
        { ext: "ODS", name: "OpenDocument sheet", icon: "#i-file-xls", color: "var(--file-sheet)", workspace: "Table", detail: "View sheets, edit cells, save CSV", status: "full" },
        { ext: "CSV", name: "Comma separated", icon: "#i-file-csv", color: "var(--file-sheet)", workspace: "Table", detail: "Editable grid, save CSV", status: "full" },
        { ext: "TSV", name: "Tab separated", icon: "#i-file-csv", color: "var(--file-sheet)", workspace: "Table", detail: "Editable grid, save CSV", status: "full" },
        { ext: "PPTX", name: "PowerPoint deck", icon: "#i-file-ppt", color: "var(--file-slide)", workspace: "Inspector", detail: "Read-only slide text preview", status: "text" },
        { ext: "PPT", name: "PowerPoint 97–2003", icon: "#i-file-ppt", color: "var(--file-slide)", workspace: "Inspector", detail: "Blocked — needs LibreOffice", status: "blocked" },
        { ext: "ODP", name: "OpenDocument slides", icon: "#i-file-ppt", color: "var(--file-slide)", workspace: "Inspector", detail: "Read-only slide text preview", status: "text" },
      ],
    },
    {
      group: "Images",
      items: [
        { ext: "JPG", name: "Photo", icon: "#i-file-jpg", color: "var(--file-image)", workspace: "Canvas", detail: "View, resize, crop, rotate, convert, compress; Batch workspace", status: "full" },
        { ext: "PNG", name: "Lossless image", icon: "#i-file-png", color: "var(--file-image)", workspace: "Canvas", detail: "View, resize, crop, rotate, convert, compress; Batch workspace", status: "full" },
        { ext: "GIF", name: "Animated image", icon: "#i-file-image", color: "var(--file-image)", workspace: "Canvas", detail: "View first frame, transform, convert", status: "full" },
        { ext: "WebP", name: "Web image", icon: "#i-file-image", color: "var(--file-image)", workspace: "Canvas", detail: "View, resize, crop, rotate, convert, compress; Batch workspace", status: "full" },
        { ext: "AVIF", name: "Next-gen image", icon: "#i-file-image", color: "var(--file-image)", workspace: "Canvas", detail: "View, resize, crop, rotate, convert, compress; Batch workspace", status: "full" },
        { ext: "HEIC", name: "Apple photo", icon: "#i-file-image", color: "var(--file-image)", workspace: "Canvas", detail: "macOS only via ImageIO; unsupported on Windows", status: "macos" },
        { ext: "TIFF", name: "Print image", icon: "#i-file-image", color: "var(--file-image)", workspace: "Canvas", detail: "View, resize, crop, rotate, convert", status: "full" },
        { ext: "BMP", name: "Bitmap", icon: "#i-file-image", color: "var(--file-image)", workspace: "Canvas", detail: "View, resize, crop, rotate, convert", status: "full" },
        { ext: "SVG", name: "Vector image", icon: "#i-file-svg", color: "var(--file-image)", workspace: "Canvas", detail: "Rasterized locally for preview and edits", status: "full" },
        { ext: "ICO", name: "App icon", icon: "#i-file-image", color: "var(--file-image)", workspace: "Canvas", detail: "View, resize, crop, rotate, convert", status: "full" },
      ],
    },
    {
      group: "Audio and video",
      items: [
        { ext: "MP3", name: "Audio", icon: "#i-file-audio", color: "var(--file-audio)", workspace: "Media", detail: "Inspect, waveform, trim, speed, compress, convert; Batch workspace", status: "full" },
        { ext: "WAV", name: "Uncompressed audio", icon: "#i-file-audio", color: "var(--file-audio)", workspace: "Media", detail: "Inspect, waveform, trim, speed, compress, convert; Batch workspace", status: "full" },
        { ext: "OGG", name: "Open audio", icon: "#i-file-audio", color: "var(--file-audio)", workspace: "Media", detail: "Proxy preview, waveform, trim, speed, compress, convert", status: "full" },
        { ext: "FLAC", name: "Lossless audio", icon: "#i-file-audio", color: "var(--file-audio)", workspace: "Media", detail: "Inspect, waveform, trim, speed, compress, convert", status: "full" },
        { ext: "M4A", name: "Apple audio", icon: "#i-file-audio", color: "var(--file-audio)", workspace: "Media", detail: "Inspect, waveform, trim, speed, compress, convert", status: "full" },
        { ext: "AAC", name: "Audio", icon: "#i-file-audio", color: "var(--file-audio)", workspace: "Media", detail: "Inspect, waveform, trim, speed, compress, convert", status: "full" },
        { ext: "MP4", name: "Video", icon: "#i-file-video", color: "var(--file-video)", workspace: "Media", detail: "Timeline, trim, crop, resize, rotate, speed, compress, GIF; Batch workspace", status: "full" },
        { ext: "MOV", name: "QuickTime", icon: "#i-file-video", color: "var(--file-video)", workspace: "Media", detail: "Timeline, trim, crop, resize, rotate, speed, compress, GIF; Batch workspace", status: "full" },
        { ext: "WebM", name: "Web video", icon: "#i-file-video", color: "var(--file-video)", workspace: "Media", detail: "Timeline, trim, crop, resize, rotate, speed, compress, GIF; Batch workspace", status: "full" },
        { ext: "AVI", name: "Video", icon: "#i-file-video", color: "var(--file-video)", workspace: "Media", detail: "Proxy preview, trim, crop, resize, rotate, speed, compress", status: "full" },
        { ext: "MKV", name: "Matroska", icon: "#i-file-video", color: "var(--file-video)", workspace: "Media", detail: "Proxy preview, trim, crop, resize, rotate, speed, compress", status: "full" },
      ],
    },
    {
      group: "Data and code",
      items: [
        { ext: "JSON", name: "Structured data", icon: "#i-file-code", color: "var(--file-data)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "XML", name: "Markup data", icon: "#i-file-code", color: "var(--file-data)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "YAML", name: "Config data", icon: "#i-file-code", color: "var(--file-data)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "SQL", name: "Database scripts", icon: "#i-file-sql", color: "var(--file-data)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "HTML", name: "Web page", icon: "#i-file-html", color: "var(--file-code)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "CSS", name: "Stylesheet", icon: "#i-file-css", color: "var(--file-code)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "JS", name: "JavaScript", icon: "#i-file-js", color: "var(--file-code)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "TS", name: "TypeScript", icon: "#i-file-ts", color: "var(--file-code)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "PY", name: "Python", icon: "#i-file-py", color: "var(--file-code)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "RS", name: "Rust", icon: "#i-file-rs", color: "var(--file-code)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
        { ext: "SH", name: "Shell script", icon: "#i-file-code", color: "var(--file-code)", workspace: "Text", detail: "Edit and save an edited copy", status: "full" },
      ],
    },
    {
      group: "Archives and fonts",
      items: [
        { ext: "ZIP", name: "Archive", icon: "#i-file-zip", color: "var(--file-archive)", workspace: "Archive", detail: "List, extract safely, create", status: "full" },
        { ext: "RAR", name: "Archive", icon: "#i-file-zip", color: "var(--file-archive)", workspace: "Archive", detail: "List and extract safely (read-only via libarchive)", status: "text" },
        { ext: "7Z", name: "Archive", icon: "#i-file-zip", color: "var(--file-archive)", workspace: "Archive", detail: "List, extract safely, create", status: "full" },
        { ext: "TAR", name: "Archive", icon: "#i-file-zip", color: "var(--file-archive)", workspace: "Archive", detail: "List, extract safely, create", status: "full" },
        { ext: "GZ", name: "Compressed", icon: "#i-file-zip", color: "var(--file-archive)", workspace: "Archive", detail: "Decompress and compress copy", status: "full" },
        { ext: "TTF", name: "TrueType font", icon: "#i-file-font", color: "var(--file-font)", workspace: "Inspector", detail: "Local glyph preview", status: "full" },
        { ext: "OTF", name: "OpenType font", icon: "#i-file-font", color: "var(--file-font)", workspace: "Inspector", detail: "Local glyph preview", status: "full" },
        { ext: "WOFF", name: "Web font", icon: "#i-file-font", color: "var(--file-font)", workspace: "Inspector", detail: "Local glyph preview", status: "full" },
        { ext: "WOFF2", name: "Web font", icon: "#i-file-font", color: "var(--file-font)", workspace: "Inspector", detail: "Local glyph preview", status: "full" },
      ],
    },
  ];

  const totalCount = GROUPS.reduce((sum, group) => sum + group.items.length, 0);

  let query = "";
  let searchInput: HTMLInputElement | undefined;

  $: normalized = query.trim().toLowerCase();
  $: filteredGroups = GROUPS.map((group) => ({
    group: group.group,
    items: group.items.filter(
      (item) =>
        !normalized ||
        `${item.ext} ${item.name} ${item.workspace} ${item.detail}`
          .toLowerCase()
          .includes(normalized),
    ),
  })).filter((group) => group.items.length > 0);
  $: visibleCount = filteredGroups.reduce((sum, group) => sum + group.items.length, 0);

  onMount(async () => {
    await tick();
    searchInput?.focus();
  });

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  }
</script>

<div class="sheet-scrim" role="presentation" onclick={onClose} onkeydown={onKeydown}>
  <div
    class="sheet-dialog"
    role="dialog"
    aria-modal="true"
    aria-label="Supported file types"
    tabindex="-1"
    onclick={(event) => event.stopPropagation()}
    onkeydown={onKeydown}
  >
    <header class="sheet-head">
      <div>
        <h2>Supported file types</h2>
        <p>{totalCount} listed formats across 7 workspaces and the Inspector. Originals are never overwritten.</p>
      </div>
      <button type="button" class="iconbtn" aria-label="Close formats" onclick={onClose}>
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-close" /></svg>
      </button>
    </header>

    <div class="sheet-searchbar">
      <label class="sheet-search">
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-search" /></svg>
        <input
          bind:this={searchInput}
          bind:value={query}
          type="search"
          placeholder="Filter by extension, type or workspace"
          aria-label="Filter supported file types"
          autocomplete="off"
          spellcheck="false"
        />
      </label>
      <span class="sheet-count">
        {normalized ? `${visibleCount} of ${totalCount}` : `${totalCount} formats`}
      </span>
    </div>

    <div class="sheet-body">
      {#if filteredGroups.length}
        <div class="sheet-groups">
          {#each filteredGroups as group}
            <section class="sheet-group">
              <h3>{group.group}</h3>
              <ul>
                {#each group.items as item}
                  <li>
                    <span class="fmt-mark">
                      <svg class="fmt-ico" style:color={item.color} viewBox="0 0 24 24" aria-hidden="true">
                        <use href={item.icon} />
                      </svg>
                      <span class="fmt-ext">{item.ext}</span>
                    </span>
                    <span class="fmt-info">
                      <span class="fmt-name">{item.name}</span>
                      <span class="fmt-detail" class:blocked={item.status === "blocked"}>
                        {item.workspace} — {item.detail}
                      </span>
                    </span>
                  </li>
                {/each}
              </ul>
            </section>
          {/each}
        </div>
      {:else}
        <p class="sheet-empty">No format matched “{query}”. Try “pdf”, “mp4”, “xlsx” or “archive”.</p>
      {/if}

      <p class="sheet-extra">
        Also recognized in Media and Archives: OPUS, AIFF, WMA, M4V, WMV, FLV, MPEG, MPG and TGZ.
        DOC and PPT open with an honest read-only notice because their engines are not bundled. RAR extraction is read-only via bundled libarchive.
      </p>
    </div>

    <footer class="sheet-foot">
      <span>Local only — no uploads</span>
      <button type="button" class="btn2" onclick={onClose}>Close</button>
    </footer>
  </div>
</div>

<style>
  .sheet-scrim {
    position: fixed;
    inset: 0;
    z-index: 85;
    display: grid;
    place-items: center;
    padding: 24px;
    background: var(--scrim);
  }
  .sheet-dialog {
    width: min(860px, 94vw);
    max-height: min(760px, 90vh);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-dialog);
    background: var(--bg-surface);
    box-shadow: var(--shadow-float);
    color: var(--text-primary);
  }
  .sheet-head {
    flex: none;
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 16px 16px 14px 20px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .sheet-head h2 {
    margin: 0 0 2px;
    font-size: var(--text-lg);
    font-weight: 500;
  }
  .sheet-head p {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .sheet-head .iconbtn {
    margin-left: auto;
  }
  .sheet-searchbar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 20px;
    background: var(--bg-subtle);
    border-bottom: 1px solid var(--border-subtle);
  }
  .sheet-search {
    flex: 1;
    max-width: 420px;
    height: 36px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-secondary);
  }
  .sheet-search:focus-within {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }
  .sheet-search .ico {
    width: 16px;
    height: 16px;
  }
  .sheet-search input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    font: 400 var(--text-sm)/1.4 var(--font-ui);
    color: var(--text-primary);
  }
  .sheet-count {
    margin-left: auto;
    font-size: var(--text-xs);
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }
  .sheet-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 18px 20px 20px;
  }
  .sheet-groups {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 24px 32px;
  }
  .sheet-group h3 {
    margin: 0 0 8px;
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--text-primary);
  }
  .sheet-group ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .sheet-group li {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 6px 8px;
    border-radius: var(--radius-control);
  }
  .sheet-group li:hover {
    background: var(--bg-subtle);
  }
  .fmt-mark {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 78px;
    flex: none;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-primary);
  }
  .fmt-ico {
    width: 18px;
    height: 18px;
    flex: none;
  }
  .fmt-info {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .fmt-name {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-primary);
  }
  .fmt-detail {
    font-size: var(--text-xs);
    color: var(--text-secondary);
    line-height: 1.4;
  }
  .fmt-detail.blocked {
    color: var(--file-pdf);
  }
  .sheet-empty {
    margin: 24px 0;
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }
  .sheet-extra {
    margin: 20px 0 0;
    padding-top: 14px;
    border-top: 1px solid var(--border-subtle);
    font-size: var(--text-xs);
    line-height: 1.55;
    color: var(--text-secondary);
  }
  .sheet-foot {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 20px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  @media (max-width: 760px) {
    .sheet-groups {
      grid-template-columns: 1fr;
    }
    .sheet-scrim {
      padding: 12px;
    }
  }
</style>
