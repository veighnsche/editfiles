<script lang="ts">
  import { get } from "svelte/store";
  import type { DeskWin, Doc, DocKind } from "./types";
  import { COPY } from "./copy";
  import { pickFiles } from "./files";
  import { docs, deskMetrics, openDoc, openPage, closeWindow, markWelcomeSeen, placeIcon } from "./state";
  import { importFiles } from "./state";
  import { openHelp, showToast } from "./ui";
  import { openMenu } from "./menu";
  import DownloadContent from "./DownloadContent.svelte";

  export let win: DeskWin;

  const ICONS: Record<DocKind, string> = {
    pdf: "file-pdf",
    table: "file-csv",
    image: "file-image",
    text: "file-text",
  };

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function metrics() {
    return get(deskMetrics);
  }

  function openFile(id: string) {
    const { w, h } = metrics();
    openDoc(id, w, h);
  }

  function openFilesPage(closeWelcome = false) {
    const { w, h } = metrics();
    if (closeWelcome) {
      markWelcomeSeen();
      closeWindow(win.id);
    }
    openPage("files", w, h);
  }

  function openDownloadPage() {
    const { w, h } = metrics();
    closeWindow(win.id);
    openPage("download", w, h);
  }

  async function handleDrop(event: DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    const files = [...(event.dataTransfer?.files ?? [])];
    if (!files.length) return;
    const { w, h } = metrics();
    const count = await importFiles(files, { mode: "open", deskW: w, deskH: h });
    if (count) showToast(`${count} file${count === 1 ? "" : "s"} opened.`);
    else showToast("This file type needs the desktop app.");
  }

  function addToDesktop(doc: Doc) {
    const { w, h } = metrics();
    placeIcon(doc.id, null, w, h);
    showToast(`${doc.name} added to the desktop.`);
  }

  function rowMenu(event: MouseEvent, doc: Doc) {
    event.preventDefault();
    event.stopPropagation();
    openMenu(event.clientX, event.clientY, [
      { label: "Open", icon: "open", action: () => openFile(doc.id) },
      { label: "Add to desktop", icon: "plus", action: () => addToDesktop(doc) },
      { label: "File info", icon: "info", action: () => showToast(`${doc.name} · ${formatBytes(doc.size)} · local only`) },
    ]);
  }

  const features = [
    ["file-pdf", "PDF", "Read, rotate, combine and save a copy."],
    ["file-image", "Images", "Resize, convert and save a copy."],
    ["file-csv", "Tables", "Open, edit and export CSV."],
    ["file-text", "Text", "Edit and save a copy."],
  ];
</script>

{#if win.page === "welcome"}
  <div class="desk-page desk-welcome">
    <p class="desk-kicker">{COPY.landing.kicker}</p>
    <h1>{COPY.landing.headline}</h1>
    <p class="desk-lede">{COPY.landing.body}</p>

    <div class="desk-feature-grid">
      {#each features as [iconName, title, copy]}
        <div class="desk-feature">
          <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href={`#i-${iconName}`}></use></svg>
          <div><b>{title}</b><span>{copy}</span></div>
        </div>
      {/each}
    </div>

    <div class="desk-actions">
      <button type="button" class="btn-primary" onclick={() => openFilesPage(true)}>
        <svg class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg>
        {COPY.landing.primary}
      </button>
      <button type="button" class="btn-outline" onclick={openHelp}>
        <svg class="ico" viewBox="0 0 256 256"><use href="#i-help"></use></svg>
        {COPY.landing.secondary}
      </button>
      <button type="button" class="linkbtn" onclick={openDownloadPage}>
        {COPY.landing.download}
      </button>
    </div>

    <p class="desk-note">No account. No upload. No telemetry. PDF, images, tables and text work in this browser; video, audio and archives are available in the desktop app.</p>
  </div>
{:else if win.page === "files"}
  <div class="desk-page desk-files-page" role="region" aria-label="Files" ondragover={(event) => event.preventDefault()} ondrop={handleDrop}>
    <div class="desk-page-head">
      <h1>{COPY.files.title}</h1>
      <p class="desk-lede">{COPY.files.body}</p>
    </div>

    <div class="desk-dropcard" onclick={() => pickFiles("open")} role="button" tabindex="0" onkeydown={(e) => (e.key === "Enter" || e.key === " ") && pickFiles("open")}>
      <svg class="ico" viewBox="0 0 256 256"><use href="#i-open"></use></svg>
      <div>
        <b>{COPY.files.open}</b>
        <span>{COPY.files.drop}</span>
      </div>
      <button type="button" class="btn-primary" onclick={(e) => { e.stopPropagation(); pickFiles("open"); }}>
        {COPY.files.open}
      </button>
    </div>

    <div class="desk-add-row">
      <button type="button" class="btn-outline" onclick={() => pickFiles("desktop")}>
        <svg class="ico" viewBox="0 0 256 256"><use href="#i-plus"></use></svg>
        {COPY.files.add}
      </button>
      <span>{COPY.files.addNote}</span>
    </div>

    <div class="desk-section-head">
      <h2>{COPY.files.recent}</h2>
      <button type="button" class="linkbtn" onclick={openHelp}>See supported files</button>
    </div>

    <div class="desk-recents">
      {#each $docs as doc}
        <button type="button" class="desk-row" onclick={() => openFile(doc.id)} oncontextmenu={(event) => rowMenu(event, doc)}>
          <span class="desk-recent-icon {doc.kind}">
            <svg class="ico" viewBox="0 0 256 256"><use href={`#i-${ICONS[doc.kind]}`}></use></svg>
          </span>
          <span class="desk-row-main">
            <b>{doc.name}</b>
            <span>{doc.kind === "pdf" ? "PDF" : doc.kind === "table" ? "Table" : doc.kind === "image" ? "Image" : "Text"} · {formatBytes(doc.size)}{doc.pages ? ` · ${doc.pages} pages` : ""}</span>
          </span>
          <span class="desk-row-side">{doc.source === "sample" ? "Sample" : "Imported"}</span>
        </button>
      {/each}
    </div>
  </div>
{:else}
  <div class="desk-page desk-download-page">
    <DownloadContent onOpenFiles={() => openFilesPage()} />
  </div>
{/if}
