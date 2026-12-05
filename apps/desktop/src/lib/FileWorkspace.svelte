<script lang="ts">
  import { onMount } from "svelte";
  import { convertFileSrc } from "@tauri-apps/api/core";

  type Props = {
    path: string;
    name: string;
    kind: string;
    ext?: string;
    size: string;
    detail?: string;
    entries?: string[];
  };

  export let doc: Props;
  export let onNotify: (message: string) => void = () => {};

  let assetUrl = "";
  let imageWidth = 0;
  let imageHeight = 0;
  let imageError = "";
  let imageZoom = 1;
  let textContent = "";
  let textError = "";
  let tableRows: string[][] = [];
  let tableColumns = 0;
  let tableTruncated = false;
  let loading = true;
  let mediaError = "";
  let fontLoaded = false;
  let fontError = "";

  $: ext = (doc.ext || doc.name.split(".").pop() || "").toLowerCase();
  $: isVideo = ["mp4", "mov", "webm", "avi", "mkv"].includes(ext);
  $: kindLabel =
    doc.kind === "image"
      ? "Image"
      : doc.kind === "table"
        ? "Table"
        : doc.kind === "text"
          ? "Text"
          : doc.kind === "media"
            ? "Media"
            : doc.kind === "archive"
              ? "Archive"
              : doc.kind === "font"
                ? "Font"
                : "Inspector";

  onMount(() => {
    assetUrl = convertFileSrc(doc.path);

    if (doc.kind === "text" || doc.kind === "table") {
      void loadText();
    }
    if (doc.kind === "font") {
      void loadFont();
    }
  });

  async function loadText() {
    loading = true;
    textError = "";
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const text = await invoke<string>("read_text_file", { path: doc.path });
      textContent = text;
      if (doc.kind === "table") {
        parseTable(text);
      }
    } catch (error) {
      textError =
        typeof error === "string" ? error : "This file could not be read.";
    } finally {
      loading = false;
    }
  }

  function parseCsv(text: string, delimiter: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let value = "";
    let quoted = false;

    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (quoted) {
        if (character === '"' && text[index + 1] === '"') {
          value += '"';
          index += 1;
        } else if (character === '"') {
          quoted = false;
        } else {
          value += character;
        }
      } else if (character === '"') {
        quoted = true;
      } else if (character === delimiter) {
        row.push(value);
        value = "";
      } else if (character === "\n") {
        row.push(value);
        rows.push(row);
        row = [];
        value = "";
      } else if (character !== "\r") {
        value += character;
      }
    }

    if (value.length || row.length) {
      row.push(value);
      rows.push(row);
    }
    return rows;
  }

  function parseTable(text: string) {
    const delimiter = ext === "tsv" ? "\t" : ",";
    const rows = parseCsv(text, delimiter);
    tableColumns = rows.reduce(
      (maximum, row) => Math.max(maximum, row.length),
      0,
    );
    tableTruncated = rows.length > 500 || tableColumns > 50;
    tableRows = rows
      .slice(0, 500)
      .map((row) => row.slice(0, 50));
  }

  async function loadFont() {
    try {
      const face = new FontFace("EditFilesPreview", `url("${assetUrl}")`);
      await face.load();
      document.fonts.add(face);
      fontLoaded = true;
    } catch {
      fontError = "This font could not be loaded in the local webview.";
    }
  }

  async function copyFile() {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dot = doc.name.lastIndexOf(".");
      const stem = dot >= 0 ? doc.name.slice(0, dot) : doc.name;
      const extension = dot >= 0 ? doc.name.slice(dot + 1) : "bin";
      const destination = await save({
        defaultPath: `${stem}-copy.${extension}`,
      });
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("copy_file", {
        source: doc.path,
        destination,
      });
      onNotify(`Saved a copy (${formatBytes(bytes)}). The original is untouched.`);
    } catch (error) {
      onNotify(
        typeof error === "string" ? error : "The copy could not be written.",
      );
    }
  }

  async function saveText() {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dot = doc.name.lastIndexOf(".");
      const stem = dot >= 0 ? doc.name.slice(0, dot) : doc.name;
      const extension = ext || "txt";
      const destination = await save({
        defaultPath: `${stem}-edited.${extension}`,
      });
      if (!destination) return;
      const bytes = new TextEncoder().encode(textContent);
      let binary = "";
      const chunk = 0x8000;
      for (let index = 0; index < bytes.length; index += chunk) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
      }
      const { invoke } = await import("@tauri-apps/api/core");
      const written = await invoke<number>("write_base64_file", {
        destination,
        data: btoa(binary),
      });
      onNotify(`Saved an edited copy (${formatBytes(written)}). The original is untouched.`);
    } catch (error) {
      onNotify(
        typeof error === "string" ? error : "The edited copy could not be written.",
      );
    }
  }

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
</script>

<section class="fileworkspace">
  <aside class="filerail" aria-label={`${kindLabel} tools`}>
    <p class="rail-title">{kindLabel}</p>
    <p class="file-detail">{doc.detail || ext.toUpperCase()}</p>
    <p class="file-detail">{doc.size}</p>
    {#if doc.kind === "image" && imageWidth}
      <p class="file-detail">{imageWidth} × {imageHeight}</p>
    {/if}
    {#if doc.kind === "archive"}
      <p class="file-detail">{doc.entries?.length ?? 0} entries</p>
    {/if}

    <div class="file-actions">
      {#if doc.kind === "image"}
        <button class="rail-tool" onclick={() => (imageZoom = 1)}>Fit width</button>
        <button class="rail-tool" onclick={() => (imageZoom = 2)}>Actual size</button>
      {/if}
      {#if doc.kind === "text"}
        <button class="rail-tool" onclick={saveText}>Save an edited copy</button>
      {/if}
      <button class="rail-tool" onclick={copyFile}>Save a copy</button>
    </div>

    <p class="rail-note">Everything stays on this computer.</p>
  </aside>

  <div class="filecanvas">
    {#if doc.kind === "image"}
      <div class="imagewrap">
        {#if imageError}
          <div class="empty">
            <p class="empty-title">This image could not be decoded</p>
            <p>{imageError}</p>
          </div>
        {:else}
          <img
            src={assetUrl}
            alt={doc.name}
            style:width={`${imageZoom * 100}%`}
            onload={(event) => {
              const image = event.currentTarget as HTMLImageElement;
              imageWidth = image.naturalWidth;
              imageHeight = image.naturalHeight;
            }}
            onerror={() => {
              imageError = "The local webview does not support this image format.";
            }}
          />
        {/if}
      </div>
    {:else if doc.kind === "table"}
      {#if loading}
        <p class="status">Reading the table…</p>
      {:else if textError}
        <div class="empty"><p class="empty-title">Could not read this table</p><p>{textError}</p></div>
      {:else}
        <div class="tablewrap">
          <table class="data-table">
            {#if tableRows.length}
              <thead>
                <tr>{#each tableRows[0] as cell}<th>{cell}</th>{/each}</tr>
              </thead>
              <tbody>
                {#each tableRows.slice(1) as row}
                  <tr>{#each row as cell}<td>{cell}</td>{/each}</tr>
                {/each}
              </tbody>
            {/if}
          </table>
        </div>
        <p class="status">{tableRows.length} rows · {tableColumns} columns{#if tableTruncated} · preview truncated{/if}</p>
      {/if}
    {:else if doc.kind === "text"}
      {#if loading}
        <p class="status">Reading the file…</p>
      {:else if textError}
        <div class="empty"><p class="empty-title">Could not read this file</p><p>{textError}</p></div>
      {:else}
        <textarea class="texteditor" bind:value={textContent} spellcheck="false" aria-label={`Edit ${doc.name}`}></textarea>
      {/if}
    {:else if doc.kind === "media"}
      <div class="mediawrap">
        {#if isVideo}
          <video controls preload="metadata" src={assetUrl} onerror={() => (mediaError = "This video codec is not supported by the local webview.")}>
            <track kind="captions" />
          </video>
        {:else}
          <audio controls preload="metadata" src={assetUrl} onerror={() => (mediaError = "This audio codec is not supported by the local webview.")}></audio>
        {/if}
        {#if mediaError}<p class="status">{mediaError}</p>{/if}
      </div>
    {:else if doc.kind === "archive"}
      <div class="archivewrap">
        {#if doc.entries?.length}
          <ul class="entry-list">
            {#each doc.entries as entry}<li>{entry}</li>{/each}
          </ul>
          <p class="status">Showing the first {doc.entries.length} entries.</p>
        {:else}
          <div class="empty">
            <p class="empty-title">Archive preview</p>
            <p>Listing is available for ZIP files. TAR, GZ, 7Z and RAR listing comes with the archive engine.</p>
          </div>
        {/if}
      </div>
    {:else if doc.kind === "font"}
      <div class="fontwrap">
        {#if fontError}
          <div class="empty"><p class="empty-title">Could not load this font</p><p>{fontError}</p></div>
        {:else}
          <p class="font-sample" class:loading={!fontLoaded} style:font-family={fontLoaded ? "EditFilesPreview" : "inherit"}>
            Handgloves 0123
          </p>
          <p class="status">{fontLoaded ? "Rendered locally from the font file." : "Loading the font…"}</p>
        {/if}
      </div>
    {:else}
      <div class="empty inspector">
        <p class="empty-title">{doc.name}</p>
        <p>{doc.detail || "Unsupported format"}</p>
        <dl>
          <div><dt>Format</dt><dd>{ext.toUpperCase() || "Unknown"}</dd></div>
          <div><dt>Size</dt><dd>{doc.size}</dd></div>
          <div><dt>Source</dt><dd>Local file. The original is untouched.</dd></div>
        </dl>
        <p class="status">A real editing/conversion engine for this format is still a later milestone.</p>
      </div>
    {/if}
  </div>
</section>

<style>
  .fileworkspace{flex:1;min-height:0;display:flex;background:var(--bg-canvas)}
  .filerail{
    width:200px;flex:none;overflow:auto;padding:16px 12px;
    background:var(--bg-surface);border-right:1px solid var(--border-subtle);
  }
  .rail-title{margin:0 0 6px;font-size:var(--text-xs);font-weight:500;color:var(--text-secondary)}
  .file-detail{margin:0 0 4px;font-size:var(--text-xs);color:var(--text-secondary)}
  .file-actions{display:flex;flex-direction:column;gap:2px;margin-top:18px}
  .rail-tool{
    display:flex;align-items:center;width:100%;padding:8px;border:0;border-radius:var(--radius-control);
    background:transparent;font:inherit;font-size:var(--text-xs);color:var(--text-primary);
    text-align:left;cursor:pointer;
  }
  .rail-tool:hover{background:var(--bg-subtle)}
  .rail-note{margin:18px 0 0;font-size:var(--text-xs);line-height:1.5;color:var(--text-secondary)}
  .filecanvas{flex:1;min-width:0;overflow:auto;padding:24px}
  .imagewrap{display:flex;justify-content:center;align-items:flex-start;min-height:100%}
  .imagewrap img{display:block;max-width:none;height:auto;border:1px solid var(--border-strong);background:var(--paper)}
  .tablewrap{overflow:auto;background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-panel)}
  .data-table{border-collapse:collapse;width:100%;font-size:var(--text-xs);font-variant-numeric:tabular-nums}
  .data-table th{
    position:sticky;top:0;padding:9px 12px;background:var(--bg-subtle);
    text-align:left;font-weight:500;color:var(--text-secondary);white-space:nowrap;
  }
  .data-table td{padding:8px 12px;border-top:1px solid var(--border-subtle);color:var(--text-primary);white-space:nowrap}
  .data-table tr:hover td{background:var(--bg-subtle)}
  .texteditor{
    width:100%;min-height:100%;box-sizing:border-box;padding:24px;
    border:1px solid var(--border-subtle);border-radius:var(--radius-panel);
    background:var(--bg-surface);color:var(--text-primary);
    font:400 var(--text-sm)/1.65 var(--font-ui);resize:none;
  }
  .texteditor:focus{outline:2px solid var(--focus-ring);outline-offset:-1px}
  .mediawrap{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100%;gap:12px}
  .mediawrap audio{width:min(560px,100%)}
  .mediawrap video{max-width:100%;max-height:70vh;background:#000}
  .archivewrap{max-width:720px}
  .entry-list{
    list-style:none;margin:0;padding:6px;background:var(--bg-surface);
    border:1px solid var(--border-subtle);border-radius:var(--radius-panel);
    font-size:var(--text-xs);color:var(--text-primary);
  }
  .entry-list li{padding:7px 8px;border-radius:var(--radius-control);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .entry-list li:hover{background:var(--bg-subtle)}
  .fontwrap{display:flex;flex-direction:column;justify-content:center;min-height:100%;gap:12px}
  .font-sample{font-size:52px;line-height:1.2;color:var(--text-primary);margin:0}
  .font-sample.loading{opacity:.4}
  .status{margin:12px 0 0;font-size:var(--text-xs);color:var(--text-secondary)}
  .empty{
    max-width:560px;margin:8vh auto;padding:24px;
    background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-panel);
    color:var(--text-secondary);font-size:var(--text-sm);line-height:1.6;
  }
  .empty-title{margin:0 0 8px;font-size:var(--text-lg);font-weight:500;color:var(--text-primary)}
  .inspector dl{display:grid;grid-template-columns:100px 1fr;gap:8px 16px;margin:20px 0 0;font-size:var(--text-xs)}
  .inspector dt{color:var(--text-secondary)}
  .inspector dd{margin:0;color:var(--text-primary);overflow-wrap:anywhere}
  @media (max-width:880px){
    .filerail{width:168px}
    .filecanvas{padding:16px}
    .font-sample{font-size:34px}
  }
  @media (max-width:720px){
    .fileworkspace{flex-direction:column}
    .filerail{width:100%;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;border-right:0;border-bottom:1px solid var(--border-subtle)}
    .rail-title,.rail-note{display:none}
    .file-actions{flex-direction:row;margin:0}
  }
</style>
