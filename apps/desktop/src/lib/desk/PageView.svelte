<script lang="ts">
  import { get } from "svelte/store";
  import type { DeskWin, Doc } from "./types";
  import { COPY } from "./copy";
  import { pickFiles } from "./files";
  import { docs, deskMetrics, openPage, closeWindow, markWelcomeSeen } from "./state";
  import { importFiles, importSummary } from "./state";
  import { openHelp, showToast } from "./ui";
  import { openMenu } from "./menu";
  import DownloadContent from "./DownloadContent.svelte";
  import GeneratorView from "./GeneratorView.svelte";
  import BatchView from "./BatchView.svelte";
  import { docIcon, docKindLabel, formatBytes } from "./labels";
  import { editedDocs } from "./edited";
  import { createNew, openNewChooser } from "./create";
  import { BLANK_OPTIONS, TEMPLATE_OPTIONS } from "../newChoices";
  import { ACTIONS } from "../vocabulary.ts";
  import {
    combinePdfs,
    compressFiles,
    confirmDelete,
    downloadFiles,
    fileMenuItems,
    openFile,
    openFiles,
    originTag,
    startBatch,
  } from "./fileActions";

  export let win: DeskWin;

  function metrics() {
    return get(deskMetrics);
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
    const result = await importFiles(files, { mode: "open", deskW: w, deskH: h });
    showToast(importSummary(result, "open"));
  }

  // ---- Files: search, sort, filter, select ----

  type Sort = "opened" | "name" | "size" | "kind";
  type Filter = "all" | "pdf" | "image" | "table" | "text" | "media" | "other";
  const FILTERS: [Filter, string][] = [
    ["all", "All"],
    ["pdf", "PDF"],
    ["image", "Images"],
    ["table", "Spreadsheets"],
    ["text", "Text"],
    ["media", "Media"],
    ["other", "Other"],
  ];
  let query = "";
  let sort: Sort = "opened";
  let filter: Filter = "all";
  let showExamples = false;
  let selected = new Set<string>();
  let anchorId: string | null = null;

  function matchesFilter(doc: Doc, value: Filter): boolean {
    if (value === "all") return true;
    if (value === "other") return !["pdf", "image", "table", "text", "media"].includes(doc.kind);
    return doc.kind === value;
  }

  function sorted(list: Doc[], by: Sort): Doc[] {
    const copy = [...list];
    if (by === "name") return copy.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (by === "size") return copy.sort((a, b) => b.size - a.size);
    if (by === "kind") return copy.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return copy.sort((a, b) => (b.openedAt ?? b.createdAt) - (a.openedAt ?? a.createdAt));
  }

  $: needle = query.trim().toLowerCase();
  $: visible = sorted(
    $docs.filter((doc) => matchesFilter(doc, filter) && (!needle || doc.name.toLowerCase().includes(needle))),
    sort,
  );
  $: ownFiles = visible.filter((doc) => doc.source !== "sample");
  $: examples = visible.filter((doc) => doc.source === "sample");
  // Examples stay folded away unless searching or there is nothing else.
  $: examplesOpen = showExamples || !!needle || !ownFiles.length;
  $: rows = examplesOpen ? [...ownFiles, ...examples] : ownFiles;
  $: selected = new Set([...selected].filter((id) => $docs.some((doc) => doc.id === id)));
  $: selectedList = rows.filter((doc) => selected.has(doc.id));

  function onRowClick(event: MouseEvent, doc: Doc) {
    if (event.shiftKey && anchorId) {
      const from = rows.findIndex((item) => item.id === anchorId);
      const to = rows.findIndex((item) => item.id === doc.id);
      if (from >= 0 && to >= 0) {
        const [lo, hi] = from < to ? [from, to] : [to, from];
        selected = new Set([...selected, ...rows.slice(lo, hi + 1).map((item) => item.id)]);
        return;
      }
    }
    anchorId = doc.id;
    if (event.metaKey || event.ctrlKey) {
      const next = new Set(selected);
      if (next.has(doc.id)) next.delete(doc.id);
      else next.add(doc.id);
      selected = next;
      return;
    }
    if (selected.size) {
      // With a selection, a plain click picks just this row; double-click opens.
      selected = new Set([doc.id]);
      return;
    }
    openFile(doc);
  }

  function onRowKeydown(event: KeyboardEvent, doc: Doc) {
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      confirmDelete(selected.has(doc.id) ? selectedList : [doc]);
    }
  }

  function rowMenu(event: MouseEvent, doc: Doc) {
    event.preventDefault();
    event.stopPropagation();
    if (selected.size > 1 && selected.has(doc.id)) {
      openMenu(event.clientX, event.clientY, multiMenuItems());
      return;
    }
    openMenu(event.clientX, event.clientY, fileMenuItems(doc));
  }

  function multiMenuItems() {
    const list = selectedList;
    return [
      { label: ACTIONS.openFile, icon: "open", action: () => openFiles(list) },
      { label: ACTIONS.download, icon: "download", action: () => void downloadFiles(list) },
      { label: ACTIONS.batch, icon: "list", action: () => startBatch(list) },
      { label: ACTIONS.combinePdfs, icon: "combine", disabled: list.filter((doc) => doc.kind === "pdf").length < 2, action: () => void combinePdfs(list) },
      { label: "Compress…", icon: "compress", action: () => void compressFiles(list) },
      { separator: true },
      { label: ACTIONS.deleteFromEditFiles, icon: "trash", danger: true, action: () => confirmDelete(list) },
    ];
  }

  function newMenu(event: MouseEvent) {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(rect.left, rect.bottom + 4, [
      { label: ACTIONS.new, icon: "plus", shortcut: "Alt N", action: openNewChooser },
      { separator: true },
      ...[...BLANK_OPTIONS, ...TEMPLATE_OPTIONS].map((option) => ({
        label: option.label,
        icon: option.icon,
        action: () => void createNew(option.id),
      })),
    ]);
  }

  function shortDate(time: number | undefined): string {
    if (!time) return "";
    const date = new Date(time);
    const today = new Date();
    if (date.toDateString() === today.toDateString()) {
      return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    }
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  const features = [
    ["file-pdf", "PDF", "Read, rotate, combine and export."],
    ["file-image", "Images", "Crop, resize and convert."],
    ["file-csv", "Spreadsheets", "Open, edit and export CSV."],
    ["file-text", "Text", "Edit and save."],
  ];
</script>

{#if win.page === "generator"}
  <GeneratorView {win} />
{:else if win.page === "batch"}
  <BatchView {win} />
{:else if win.page === "welcome"}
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
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg>
        {COPY.landing.primary}
      </button>
      <button type="button" class="btn-outline" onclick={() => openHelp()}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-help"></use></svg>
        {COPY.landing.secondary}
      </button>
      <button type="button" class="linkbtn" onclick={openDownloadPage}>
        {COPY.landing.download}
      </button>
    </div>

    <p class="desk-note">No account. No upload. No telemetry. PDF, images, tables, text, Office documents, archives, video and audio work in this browser.</p>
  </div>
{:else if win.page === "files"}
  <div class="desk-page desk-files-page" role="region" aria-label="Files" ondragover={(event) => event.preventDefault()} ondrop={handleDrop}>
    <div class="desk-files-head">
      <div>
        <h1>{COPY.files.title}</h1>
        <p class="desk-lede">{COPY.files.body}</p>
      </div>
      <div class="desk-files-actions">
        <button type="button" class="btn-primary" onclick={() => void pickFiles("open")}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-open"></use></svg>{COPY.files.open}
        </button>
        <button type="button" class="btn-outline" aria-haspopup="menu" onclick={newMenu}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-plus"></use></svg>New
          <svg aria-hidden="true" class="ico desk-chevron-down" viewBox="0 0 256 256"><use href="#i-chevron"></use></svg>
        </button>
        <button type="button" class="btn-outline" onclick={() => void pickFiles("desktop")}>{COPY.files.add}</button>
      </div>
    </div>

    <div class="desk-files-tools">
      <input type="search" class="desk-files-search" placeholder="Search files" aria-label="Search files" bind:value={query} />
      <label class="desk-files-sort">
        Sort
        <select bind:value={sort} aria-label="Sort files">
          <option value="opened">Last opened</option>
          <option value="name">Name</option>
          <option value="size">Size</option>
          <option value="kind">Kind</option>
        </select>
      </label>
    </div>
    <div class="desk-files-chips" role="group" aria-label="Show">
      {#each FILTERS as [value, label]}
        <button type="button" class:current={filter === value} aria-pressed={filter === value} onclick={() => (filter = value)}>{label}</button>
      {/each}
    </div>

    {#if selectedList.length}
      <div class="desk-files-selection" role="toolbar" aria-label="Selected files">
        <span>{selectedList.length} selected</span>
        <button type="button" class="btn-outline" onclick={() => openFiles(selectedList)}>{ACTIONS.openFile}</button>
        <button type="button" class="btn-outline" onclick={() => void downloadFiles(selectedList)}>{ACTIONS.download}</button>
        <button type="button" class="btn-outline" onclick={() => startBatch(selectedList)}>{ACTIONS.batch}</button>
        <button type="button" class="btn-outline" disabled={selectedList.filter((doc) => doc.kind === "pdf").length < 2} onclick={() => void combinePdfs(selectedList)}>{ACTIONS.combinePdfs}</button>
        <button type="button" class="btn-outline" onclick={() => void compressFiles(selectedList)}>Compress…</button>
        <button type="button" class="btn-outline" onclick={() => confirmDelete(selectedList)}>Delete…</button>
        <button type="button" class="linkbtn" onclick={() => (selected = new Set())}>Clear</button>
      </div>
    {/if}

    <div class="desk-recents" role="listbox" aria-multiselectable="true" aria-label="Files">
      {#each rows as doc (doc.id)}
        <button
          type="button"
          class="desk-row"
          class:selected={selected.has(doc.id)}
          role="option"
          aria-selected={selected.has(doc.id)}
          onclick={(event) => onRowClick(event, doc)}
          ondblclick={() => openFile(doc)}
          onkeydown={(event) => onRowKeydown(event, doc)}
          oncontextmenu={(event) => rowMenu(event, doc)}
        >
          <span class="desk-recent-icon {doc.kind}">
            <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={`#i-${docIcon(doc.kind, doc.ext)}`}></use></svg>
          </span>
          <span class="desk-row-main">
            <b>{doc.name}</b>
            <span>{docKindLabel(doc.kind)} · {formatBytes(doc.size)}{doc.pages ? ` · ${doc.pages} pages` : ""}{$editedDocs.has(doc.id) ? " · Edited" : ""}</span>
          </span>
          <span class="desk-row-side">
            <span class="desk-tag">{originTag(doc)}</span>
            <span>{shortDate(doc.openedAt ?? doc.createdAt)}</span>
          </span>
        </button>
      {:else}
        <p class="desk-note">{COPY.files.empty}</p>
      {/each}
      {#if examples.length && !examplesOpen}
        <button type="button" class="linkbtn desk-examples-toggle" onclick={() => (showExamples = true)}>Show {examples.length} examples</button>
      {:else if examples.length && showExamples && ownFiles.length && !needle}
        <button type="button" class="linkbtn desk-examples-toggle" onclick={() => (showExamples = false)}>Hide examples</button>
      {/if}
    </div>
  </div>
{:else}
  <div class="desk-page desk-download-page">
    <DownloadContent onOpenFiles={() => openFilesPage()} />
  </div>
{/if}
