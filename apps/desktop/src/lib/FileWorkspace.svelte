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

  type ImageInfo = {
    path: string;
    name: string;
    format: string;
    width: number;
    height: number;
    bytes: number;
    alpha: boolean;
  };
  type ImageResult = {
    path: string;
    format: string;
    width: number;
    height: number;
    bytes: number;
  };

  let assetUrl = "";
  let previewUrl = "";
  let imageWidth = 0;
  let imageHeight = 0;
  let imageError = "";
  let imageInfo: ImageInfo | null = null;
  let workPath = doc.path;
  let imageHistory: string[] = [];
  let imageFuture: string[] = [];
  let imageTool: "resize" | "crop" | "encode" | "compress" | "batch" | null = null;
  let imageBusy = false;
  let imageScale: "fit" | "actual" = "fit";
  let imageNote = "";
  let resizeMode: "pixels" | "percent" = "pixels";
  let resizeWidth = 0;
  let resizeHeight = 0;
  let resizePercent = 100;
  let preserveAspect = true;
  let cropX = 0;
  let cropY = 0;
  let cropW = 0;
  let cropH = 0;
  let outputFormat = "png";
  let outputQuality = 82;
  type TableSheet = { name: string; rows: string[][]; truncated: boolean };
  type TableData = { format: string; sheets: TableSheet[] };

  let textContent = "";
  let textError = "";
  let tableRows: string[][] = [];
  let tableColumns = 0;
  let tableTruncated = false;
  let tableSheets: TableSheet[] = [];
  let activeSheet = 0;
  let tableFormat = "";
  let tableLoading = false;
  let tableError = "";
  let loading = true;
  let documentText = "";
  let documentError = "";
  let documentLoading = false;
  type ArchiveEntry = { name: string; size: number; is_dir: boolean };
  type ArchiveData = { format: string; entries: ArchiveEntry[]; truncated: boolean };

  let archiveEntries: ArchiveEntry[] = [];
  let archiveFormat = "";
  let archiveError = "";
  let archiveLoading = false;
  type MediaInfo = {
    duration: number;
    format: string;
    detail: string;
    width: number;
    height: number;
    audio: boolean;
    video: boolean;
  };

  let mediaInfo: MediaInfo | null = null;
  let mediaTool: "trim" | "audio" | "frame" | "convert" | "gif" | null = null;
  let convertFormat = "mp4";
  let mediaBusy = false;
  let trimStart = 0;
  let trimEnd = 0;
  let frameTime = 0;
  let audioFormat = "m4a";
  let mediaError = "";
  let fontLoaded = false;
  let fontError = "";

  $: ext = (doc.ext || doc.name.split(".").pop() || "").toLowerCase();
  const VIDEO_EXTENSIONS = new Set([
    "mp4", "mov", "webm", "avi", "mkv", "m4v", "wmv", "flv", "mpeg", "mpg",
  ]);
  $: isVideo = mediaInfo ? mediaInfo.video : VIDEO_EXTENSIONS.has(ext);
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
                : doc.kind === "document"
                  ? "Document"
                  : "Inspector";

  onMount(() => {
    assetUrl = convertFileSrc(doc.path);
    previewUrl = assetUrl;

    if (doc.kind === "image") {
      void loadImageInfo();
    }
    if (doc.kind === "text") {
      void loadText();
    }
    if (doc.kind === "table") {
      void loadTable();
    }
    if (doc.kind === "document") {
      void loadDocumentText();
    }
    if (doc.kind === "archive") {
      void loadArchive();
    }
    if (doc.kind === "media") {
      void loadMediaInfo();
    }
    if (doc.kind === "font") {
      void loadFont();
    }
  });

  function formatForImage(format: string): string {
    const value = format.toLowerCase();
    if (value === "jpeg") return "jpg";
    if (value === "tiff") return "tiff";
    if (["jpg", "png", "webp", "avif", "bmp", "gif", "tiff"].includes(value)) {
      return value;
    }
    return "png";
  }

  async function loadImageInfo(path = workPath) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const info = await invoke<ImageInfo>("inspect_image", { path });
      imageInfo = info;
      workPath = info.path;
      imageWidth = info.width;
      imageHeight = info.height;
      previewUrl = convertFileSrc(info.path);
      imageError = "";
      outputFormat = formatForImage(info.format);
      resizeWidth = info.width;
      resizeHeight = info.height;
      cropX = 0;
      cropY = 0;
      cropW = info.width;
      cropH = info.height;
      imageNote =
        info.format === "SVG"
          ? "SVG is rasterized for preview and editing. The original vector file is untouched."
          : info.format === "HEIC"
            ? "HEIC is decoded locally for preview and editing. The original is untouched."
            : "";
    } catch (error) {
      imageError =
        typeof error === "string"
          ? error
          : "This image could not be decoded.";
    }
  }

  function applyImageResult(result: ImageResult, message: string) {
    imageHistory = [...imageHistory, workPath];
    imageFuture = [];
    workPath = result.path;
    imageWidth = result.width;
    imageHeight = result.height;
    previewUrl = convertFileSrc(result.path);
    resizeWidth = result.width;
    resizeHeight = result.height;
    cropX = 0;
    cropY = 0;
    cropW = result.width;
    cropH = result.height;
    imageNote = `${result.format} · ${result.width} × ${result.height} · ${formatBytes(result.bytes)}`;
    onNotify(message);
  }

  async function resizeWorkingImage() {
    if (imageBusy) return;
    imageBusy = true;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<ImageResult>("resize_image", {
        source: workPath,
        destination: null,
        width: resizeMode === "pixels" ? resizeWidth : null,
        height: resizeMode === "pixels" ? resizeHeight : null,
        percent: resizeMode === "percent" ? resizePercent : null,
        preserveAspect,
        format: null,
        quality: null,
      });
      applyImageResult(result, "Resized the working copy. The original is untouched.");
      imageTool = null;
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The resize failed.");
    } finally {
      imageBusy = false;
    }
  }

  async function cropWorkingImage() {
    if (imageBusy) return;
    imageBusy = true;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<ImageResult>("crop_image", {
        source: workPath,
        destination: null,
        x: cropX,
        y: cropY,
        width: cropW,
        height: cropH,
        format: null,
        quality: null,
      });
      applyImageResult(result, "Cropped the working copy. The original is untouched.");
      imageTool = null;
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The crop failed.");
    } finally {
      imageBusy = false;
    }
  }

  async function rotateWorkingImage(
    quarterTurns: number,
    flipHorizontal = false,
    flipVertical = false,
  ) {
    if (imageBusy) return;
    imageBusy = true;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<ImageResult>("rotate_image", {
        source: workPath,
        destination: null,
        quarterTurns,
        flipHorizontal,
        flipVertical,
        format: null,
        quality: null,
      });
      applyImageResult(result, "Rotated the working copy. The original is untouched.");
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The rotation failed.");
    } finally {
      imageBusy = false;
    }
  }

  async function encodeWorkingImage(compress: boolean) {
    if (imageBusy) return;
    imageBusy = true;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<ImageResult>("encode_image", {
        source: workPath,
        destination: null,
        format: outputFormat,
        quality: outputQuality,
      });
      applyImageResult(
        result,
        compress
          ? "Compressed working copy written. The original is untouched."
          : "Converted working copy written. The original is untouched.",
      );
      imageTool = null;
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The conversion failed.");
    } finally {
      imageBusy = false;
    }
  }

  async function undoImage() {
    const previous = imageHistory[imageHistory.length - 1];
    if (!previous) return;
    imageHistory = imageHistory.slice(0, -1);
    imageFuture = [workPath, ...imageFuture];
    workPath = previous;
    await loadImageInfo(workPath);
    onNotify("Undid the last image step.");
  }

  async function redoImage() {
    const next = imageFuture[0];
    if (!next) return;
    imageFuture = imageFuture.slice(1);
    imageHistory = [...imageHistory, workPath];
    workPath = next;
    await loadImageInfo(workPath);
    onNotify("Reapplied the image step.");
  }

  async function resetImage() {
    imageHistory = [];
    imageFuture = [];
    workPath = doc.path;
    await loadImageInfo(workPath);
    imageNote = "Back to the original file.";
    onNotify("Back to the original. Nothing was changed on disk.");
  }

  async function saveImageCopy() {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const workExtension = (workPath.split(".").pop() || "png").toLowerCase();
      const dot = doc.name.lastIndexOf(".");
      const stem = dot >= 0 ? doc.name.slice(0, dot) : doc.name;
      const destination = await save({
        defaultPath: `${stem}-edited.${workExtension}`,
        filters: [{ name: workExtension.toUpperCase(), extensions: [workExtension] }],
      });
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("copy_file", {
        source: workPath,
        destination,
      });
      onNotify(`Saved the working image (${formatBytes(bytes)}). The original is untouched.`);
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The image copy could not be written.");
    }
  }

  async function batchResizeImages() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        multiple: true,
        filters: [
          { name: "Images", extensions: ["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "tiff"] },
        ],
      });
      if (!selected) return;
      const sources = Array.isArray(selected) ? selected : [selected];
      const directory = await open({ directory: true });
      if (typeof directory !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const results = await invoke<Array<{ source: string; error?: string }>>(
        "batch_resize_images",
        {
          sources,
          destinationDirectory: directory,
          width: resizeMode === "pixels" ? resizeWidth : null,
          height: resizeMode === "pixels" ? resizeHeight : null,
          percent: resizeMode === "percent" ? resizePercent : null,
          format: outputFormat,
          quality: outputQuality,
        },
      );
      const successes = results.filter((result) => !result.error).length;
      onNotify(`Batch finished: ${successes} of ${sources.length} images written.`);
      imageTool = null;
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The batch failed.");
    }
  }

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

  async function loadTable() {
    tableLoading = true;
    tableError = "";
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const data = await invoke<TableData>("read_table", { path: doc.path });
      tableSheets = data.sheets;
      tableFormat = data.format;
      selectSheet(0);
    } catch (error) {
      tableError =
        typeof error === "string" ? error : "This table could not be read.";
    } finally {
      tableLoading = false;
    }
  }

  function selectSheet(index: number) {
    activeSheet = index;
    const sheet = tableSheets[index];
    if (!sheet) return;
    tableRows = sheet.rows;
    tableColumns = sheet.rows.reduce(
      (maximum, row) => Math.max(maximum, row.length),
      0,
    );
    tableTruncated = sheet.truncated;
  }

  function updateTableCell(rowIndex: number, cellIndex: number, value: string) {
    const next = tableRows.map((row, rowPosition) =>
      rowPosition === rowIndex
        ? row.map((cell, cellPosition) =>
            cellPosition === cellIndex ? value : cell,
          )
        : row,
    );
    tableRows = next;
    tableSheets = tableSheets.map((sheet, index) =>
      index === activeSheet ? { ...sheet, rows: next } : sheet,
    );
  }

  async function saveTableCsv() {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dot = doc.name.lastIndexOf(".");
      const stem = dot >= 0 ? doc.name.slice(0, dot) : doc.name;
      const destination = await save({
        defaultPath: `${stem}-sheet.csv`,
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("write_table_csv", {
        destination,
        rows: tableRows,
      });
      onNotify(`Saved the active sheet as CSV (${formatBytes(bytes)}). The original is untouched.`);
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The CSV copy could not be written.");
    }
  }

  async function loadDocumentText() {
    documentLoading = true;
    documentError = "";
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      documentText = await invoke<string>("read_document_text", {
        path: doc.path,
      });
    } catch (error) {
      documentError =
        typeof error === "string" ? error : "This document could not be read.";
    } finally {
      documentLoading = false;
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

  async function loadMediaInfo() {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const info = await invoke<MediaInfo>("inspect_media", { path: doc.path });
      mediaInfo = info;
      trimStart = 0;
      trimEnd = info.duration || 10;
      frameTime = Math.min(1, info.duration / 2);
      convertFormat = info.video ? "mp4" : "mp3";
    } catch (error) {
      mediaError =
        typeof error === "string" ? error : "The media details could not be read.";
    }
  }

  function formatDuration(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
    const total = Math.round(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  async function trimMedia() {
    if (mediaBusy) return;
    mediaBusy = true;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dot = doc.name.lastIndexOf(".");
      const stem = dot >= 0 ? doc.name.slice(0, dot) : doc.name;
      const destination = await save({
        defaultPath: `${stem}-trim.${ext}`,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      });
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ bytes: number }>("trim_media", {
        source: doc.path,
        destination,
        start: trimStart,
        end: trimEnd,
      });
      onNotify(`Trimmed copy written (${formatBytes(result.bytes)}). The original is untouched.`);
      mediaTool = null;
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The trim failed.");
    } finally {
      mediaBusy = false;
    }
  }

  async function extractAudio() {
    if (mediaBusy) return;
    mediaBusy = true;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dot = doc.name.lastIndexOf(".");
      const stem = dot >= 0 ? doc.name.slice(0, dot) : doc.name;
      const destination = await save({
        defaultPath: `${stem}-audio.${audioFormat}`,
        filters: [{ name: "Audio", extensions: ["m4a", "mp3", "wav"] }],
      });
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ bytes: number }>("extract_audio", {
        source: doc.path,
        destination,
      });
      onNotify(`Audio copy written (${formatBytes(result.bytes)}). The original is untouched.`);
      mediaTool = null;
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The audio extraction failed.");
    } finally {
      mediaBusy = false;
    }
  }

  async function extractFrame() {
    if (mediaBusy) return;
    mediaBusy = true;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dot = doc.name.lastIndexOf(".");
      const stem = dot >= 0 ? doc.name.slice(0, dot) : doc.name;
      const destination = await save({
        defaultPath: `${stem}-frame.png`,
        filters: [{ name: "PNG", extensions: ["png"] }],
      });
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ bytes: number }>("extract_frame", {
        source: doc.path,
        destination,
        time: frameTime,
      });
      onNotify(`Frame written (${formatBytes(result.bytes)}). The original is untouched.`);
      mediaTool = null;
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The frame extraction failed.");
    } finally {
      mediaBusy = false;
    }
  }

  async function convertMediaCopy() {
    if (mediaBusy) return;
    mediaBusy = true;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dot = doc.name.lastIndexOf(".");
      const stem = dot >= 0 ? doc.name.slice(0, dot) : doc.name;
      const destination = await save({
        defaultPath: `${stem}-converted.${convertFormat}`,
        filters: [{ name: convertFormat.toUpperCase(), extensions: [convertFormat] }],
      });
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ bytes: number }>("convert_media", {
        source: doc.path,
        destination,
        format: convertFormat,
      });
      onNotify(
        `Converted a ${convertFormat.toUpperCase()} copy (${formatBytes(result.bytes)}). The original is untouched.`,
      );
      mediaTool = null;
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The conversion failed.");
    } finally {
      mediaBusy = false;
    }
  }

  async function makeGifCopy() {
    if (mediaBusy) return;
    mediaBusy = true;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dot = doc.name.lastIndexOf(".");
      const stem = dot >= 0 ? doc.name.slice(0, dot) : doc.name;
      const destination = await save({
        defaultPath: `${stem}.gif`,
        filters: [{ name: "GIF", extensions: ["gif"] }],
      });
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ bytes: number }>("convert_media", {
        source: doc.path,
        destination,
        format: "gif",
      });
      onNotify(`Wrote a GIF (${formatBytes(result.bytes)}). The original is untouched.`);
      mediaTool = null;
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The GIF could not be written.");
    } finally {
      mediaBusy = false;
    }
  }

  async function loadArchive() {
    archiveLoading = true;
    archiveError = "";
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const data = await invoke<ArchiveData>("list_archive", { path: doc.path });
      archiveEntries = data.entries;
      archiveFormat = data.format;
    } catch (error) {
      archiveError =
        typeof error === "string" ? error : "This archive could not be read.";
      archiveEntries = [];
    } finally {
      archiveLoading = false;
    }
  }

  async function extractArchive() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const destination = await open({ directory: true });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ files: number; bytes: number }>(
        "extract_archive",
        { path: doc.path, destination },
      );
      onNotify(
        `Extracted ${result.files} files (${formatBytes(result.bytes)}). The original archive is untouched.`,
      );
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The archive could not be extracted.");
    }
  }

  async function createArchive(format: "zip" | "7z" | "tar" | "tgz") {
    try {
      const { open, save } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ multiple: true });
      if (!selected) return;
      const sources = Array.isArray(selected) ? selected : [selected];
      const extension = format === "tgz" ? "tgz" : format;
      const destination = await save({
        defaultPath: `Archive.${extension}`,
        filters: [{ name: format === "tgz" ? "TAR.GZ" : format.toUpperCase(), extensions: [extension] }],
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes =
        format === "zip"
          ? await invoke<number>("create_zip", { sources, destination })
          : format === "7z"
            ? await invoke<number>("create_7z", { sources, destination })
            : await invoke<number>("create_tar", {
                sources,
                destination,
                gzip: format === "tgz",
              });
      onNotify(
        `Created a ${format.toUpperCase()} (${formatBytes(bytes)}). The originals are untouched.`,
      );
    } catch (error) {
      onNotify(
        typeof error === "string" ? error : "The archive could not be created.",
      );
    }
  }

  async function compressGzCopy() {
    try {
      const { open, save } = await import("@tauri-apps/plugin-dialog");
      const source = await open({ multiple: false });
      if (typeof source !== "string") return;
      const name = source.split(/[\\/]/).pop() ?? "file";
      const destination = await save({
        defaultPath: `${name}.gz`,
        filters: [{ name: "GZ", extensions: ["gz"] }],
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("compress_gz", { source, destination });
      onNotify(`Compressed a GZ copy (${formatBytes(bytes)}). The original is untouched.`);
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The GZ copy could not be written.");
    }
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
    {#if imageNote}<p class="file-detail">{imageNote}</p>{/if}
    {#if mediaInfo}
      <p class="file-detail">{mediaInfo.format} · {formatDuration(mediaInfo.duration)}</p>
      {#if mediaInfo.detail}<p class="file-detail">{mediaInfo.detail}</p>{/if}
    {/if}
    {#if doc.kind === "archive"}
      <p class="file-detail">{archiveEntries.length} entries</p>
    {/if}

    <div class="file-actions">
      {#if doc.kind === "image"}
        <button class="rail-tool" onclick={() => (imageScale = "fit")}>Fit width</button>
        <button class="rail-tool" onclick={() => (imageScale = "actual")}>Actual size</button>
        <div class="rail-gap"></div>
        <button class="rail-tool" onclick={() => (imageTool = "resize")}>Resize</button>
        <button class="rail-tool" onclick={() => (imageTool = "crop")}>Crop</button>
        <button class="rail-tool" onclick={() => rotateWorkingImage(1)}>Rotate right</button>
        <button class="rail-tool" onclick={() => rotateWorkingImage(3)}>Rotate left</button>
        <button class="rail-tool" onclick={() => rotateWorkingImage(0, true, false)}>Flip horizontal</button>
        <button class="rail-tool" onclick={() => rotateWorkingImage(0, false, true)}>Flip vertical</button>
        <button class="rail-tool" onclick={() => (imageTool = "encode")}>Convert</button>
        <button class="rail-tool" onclick={() => (imageTool = "compress")}>Compress</button>
        <button class="rail-tool" onclick={batchResizeImages}>Batch resize…</button>
        <div class="rail-gap"></div>
        <button class="rail-tool" onclick={undoImage} disabled={!imageHistory.length}>Undo</button>
        <button class="rail-tool" onclick={redoImage} disabled={!imageFuture.length}>Redo</button>
        <button class="rail-tool" onclick={resetImage}>Reset to original</button>
        <button class="rail-tool" onclick={saveImageCopy}>Save a copy</button>
      {:else if doc.kind === "table"}
        <button class="rail-tool" onclick={saveTableCsv}>Save sheet as CSV</button>
        <button class="rail-tool" onclick={copyFile}>Save a copy</button>
      {:else if doc.kind === "archive"}
        <button class="rail-tool" onclick={extractArchive}>Extract all…</button>
        <div class="rail-gap"></div>
        <button class="rail-tool" onclick={() => createArchive("zip")}>Create ZIP…</button>
        <button class="rail-tool" onclick={() => createArchive("7z")}>Create 7Z…</button>
        <button class="rail-tool" onclick={() => createArchive("tar")}>Create TAR…</button>
        <button class="rail-tool" onclick={() => createArchive("tgz")}>Create TAR.GZ…</button>
        <button class="rail-tool" onclick={compressGzCopy}>Compress GZ…</button>
        <div class="rail-gap"></div>
        <button class="rail-tool" onclick={copyFile}>Save a copy</button>
      {:else if doc.kind === "media"}
        <button class="rail-tool" onclick={() => (mediaTool = "trim")}>Trim…</button>
        <button class="rail-tool" onclick={() => (mediaTool = "convert")}>Convert…</button>
        {#if mediaInfo?.video}
          <button class="rail-tool" onclick={() => (mediaTool = "audio")}>Extract audio…</button>
          <button class="rail-tool" onclick={() => (mediaTool = "frame")}>Extract frame…</button>
          <button class="rail-tool" onclick={() => (mediaTool = "gif")}>Make GIF…</button>
        {/if}
        <button class="rail-tool" onclick={copyFile}>Save a copy</button>
      {:else if doc.kind === "text"}
        <button class="rail-tool" onclick={saveText}>Save an edited copy</button>
        <button class="rail-tool" onclick={copyFile}>Save a copy</button>
      {:else}
        <button class="rail-tool" onclick={copyFile}>Save a copy</button>
      {/if}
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
            src={previewUrl}
            alt={doc.name}
            style:width={imageScale === "actual" && imageWidth ? `${imageWidth}px` : "100%"}
            onload={(event) => {
              const image = event.currentTarget as HTMLImageElement;
              if (!imageWidth) {
                imageWidth = image.naturalWidth;
                imageHeight = image.naturalHeight;
              }
            }}
            onerror={() => {
              imageError = "This image could not be displayed.";
            }}
          />
        {/if}
      </div>
    {:else if doc.kind === "table"}
      {#if tableLoading}
        <p class="status">Reading the table…</p>
      {:else if tableError}
        <div class="empty"><p class="empty-title">Could not read this table</p><p>{tableError}</p></div>
      {:else}
        {#if tableSheets.length > 1}
          <div class="sheet-tabs" role="tablist" aria-label="Sheets">
            {#each tableSheets as sheet, index}
              <button class="sheet-tab" class:active={index === activeSheet} role="tab" aria-selected={index === activeSheet} onclick={() => selectSheet(index)}>{sheet.name}</button>
            {/each}
          </div>
        {/if}
        <div class="tablewrap">
          <table class="data-table">
            {#if tableRows.length}
              <thead>
                <tr>
                  {#each tableRows[0] as cell, cellIndex}
                    <th><input class="cell-input header" value={cell} aria-label={`Header ${cellIndex + 1}`} oninput={(event) => updateTableCell(0, cellIndex, event.currentTarget.value)} /></th>
                  {/each}
                </tr>
              </thead>
              <tbody>
                {#each tableRows.slice(1) as row, rowIndex}
                  <tr>
                    {#each row as cell, cellIndex}
                      <td><input class="cell-input" value={cell} aria-label={`Row ${rowIndex + 2} column ${cellIndex + 1}`} oninput={(event) => updateTableCell(rowIndex + 1, cellIndex, event.currentTarget.value)} /></td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            {/if}
          </table>
        </div>
        <p class="status">{tableRows.length} rows · {tableColumns} columns · {tableFormat}{#if tableTruncated} · preview truncated at the import limit{/if}</p>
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
        {#if archiveLoading}
          <p class="status">Reading the archive…</p>
        {:else if archiveEntries.length}
          <ul class="entry-list">
            {#each archiveEntries as entry}
              <li>
                <span class="entry-name">{entry.name}</span>
                {#if !entry.is_dir}<span class="entry-size">{formatBytes(entry.size)}</span>{/if}
              </li>
            {/each}
          </ul>
          <p class="status">{archiveFormat} · {archiveEntries.length} entries{["ZIP", "TAR", "TGZ", "GZ", "7Z"].includes(archiveFormat) ? " · extraction is real" : ""}</p>
        {:else}
          <div class="empty">
            <p class="empty-title">Archive</p>
            <p>{archiveError || "This archive has no readable entries."}</p>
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
    {:else if doc.kind === "document"}
      {#if documentLoading}
        <p class="status">Reading the document…</p>
      {:else if documentText}
        <pre class="documenttext">{documentText}</pre>
        <p class="status">Read-only text preview. Layout, editing and conversion come with the document engine.</p>
      {:else}
        <div class="empty inspector">
          <p class="empty-title">{doc.name}</p>
          <p>{doc.detail || "Document"}</p>
          <dl>
            <div><dt>Format</dt><dd>{ext.toUpperCase()}</dd></div>
            <div><dt>Size</dt><dd>{doc.size}</dd></div>
            <div><dt>Source</dt><dd>Local file. The original is untouched.</dd></div>
          </dl>
          <p class="status">{documentError || "No readable text was found."}</p>
        </div>
      {/if}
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

  {#if doc.kind === "image" && imageTool}
    <aside class="imagepanel" aria-label="Image tool">
      <div class="imagepanel-head">
        <h2>{imageTool === "resize" ? "Resize" : imageTool === "crop" ? "Crop" : imageTool === "compress" ? "Compress" : "Convert"}</h2>
        <button class="panel-close" onclick={() => (imageTool = null)} aria-label="Close tool">
          <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-close" /></svg>
        </button>
      </div>
      <div class="imagepanel-body">
        {#if imageTool === "resize"}
          <div class="seg">
            <button class:active={resizeMode === "pixels"} onclick={() => (resizeMode = "pixels")}>Pixels</button>
            <button class:active={resizeMode === "percent"} onclick={() => (resizeMode = "percent")}>Percent</button>
          </div>
          {#if resizeMode === "pixels"}
            <label class="field">Width <input type="number" min="1" bind:value={resizeWidth} /></label>
            <label class="field">Height <input type="number" min="1" bind:value={resizeHeight} /></label>
            <label class="checkline"><input type="checkbox" bind:checked={preserveAspect} /> Keep proportions</label>
          {:else}
            <label class="field">Scale <input type="number" min="1" max="1000" bind:value={resizePercent} />%</label>
          {/if}
          <button class="btn-primary btn-block" onclick={resizeWorkingImage} disabled={imageBusy}>Apply resize</button>
        {:else if imageTool === "crop"}
          <label class="field">X <input type="number" min="0" bind:value={cropX} /></label>
          <label class="field">Y <input type="number" min="0" bind:value={cropY} /></label>
          <label class="field">Width <input type="number" min="1" bind:value={cropW} /></label>
          <label class="field">Height <input type="number" min="1" bind:value={cropH} /></label>
          <button class="btn-primary btn-block" onclick={cropWorkingImage} disabled={imageBusy}>Apply crop</button>
        {:else}
          <label class="field">Format
            <select bind:value={outputFormat}>
              <option value="png">PNG</option>
              <option value="jpg">JPEG</option>
              <option value="webp">WebP</option>
              <option value="avif">AVIF</option>
              <option value="bmp">BMP</option>
              <option value="tiff">TIFF</option>
            </select>
          </label>
          {#if ["jpg", "webp", "avif"].includes(outputFormat)}
            <label class="field">Quality <span class="field-value">{outputQuality}%</span>
              <input type="range" min="1" max="100" bind:value={outputQuality} />
            </label>
          {/if}
          <button class="btn-primary btn-block" onclick={() => encodeWorkingImage(imageTool === "compress")} disabled={imageBusy}>
            {imageTool === "compress" ? "Compress working copy" : "Convert working copy"}
          </button>
        {/if}
        <p class="note">The original file is never changed. Every operation creates a working copy.</p>
      </div>
    </aside>
  {/if}
  {#if doc.kind === "media" && mediaTool}
    <aside class="imagepanel" aria-label="Media tool">
      <div class="imagepanel-head">
        <h2>{mediaTool === "trim" ? "Trim" : mediaTool === "audio" ? "Extract audio" : mediaTool === "frame" ? "Extract frame" : mediaTool === "gif" ? "Make a GIF" : "Convert"}</h2>
        <button class="panel-close" onclick={() => (mediaTool = null)} aria-label="Close tool">
          <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-close" /></svg>
        </button>
      </div>
      <div class="imagepanel-body">
        {#if mediaTool === "trim"}
          <label class="field">Start (seconds) <input type="number" min="0" step="0.1" bind:value={trimStart} /></label>
          <label class="field">End (seconds) <input type="number" min="0" step="0.1" bind:value={trimEnd} /></label>
          <button class="btn-primary btn-block" onclick={trimMedia} disabled={mediaBusy}>Trim a copy</button>
        {:else if mediaTool === "audio"}
          <label class="field">Format
            <select bind:value={audioFormat}>
              <option value="m4a">M4A</option>
              <option value="mp3">MP3</option>
              <option value="wav">WAV</option>
            </select>
          </label>
          <button class="btn-primary btn-block" onclick={extractAudio} disabled={mediaBusy}>Extract audio copy</button>
        {:else if mediaTool === "frame"}
          <label class="field">Time (seconds) <input type="number" min="0" step="0.1" bind:value={frameTime} /></label>
          <button class="btn-primary btn-block" onclick={extractFrame} disabled={mediaBusy}>Extract frame</button>
        {:else if mediaTool === "gif"}
          <p class="note">Writes a looping GIF at 12 frames per second, 640 pixels wide. Good for short clips.</p>
          <button class="btn-primary btn-block" onclick={makeGifCopy} disabled={mediaBusy}>Make a GIF copy</button>
        {:else}
          <label class="field">Format
            <select bind:value={convertFormat}>
              {#if mediaInfo?.video}
                <option value="mp4">MP4 · H.264</option>
                <option value="webm">WebM · VP9</option>
              {:else}
                <option value="mp3">MP3</option>
                <option value="wav">WAV</option>
              {/if}
            </select>
          </label>
          <button class="btn-primary btn-block" onclick={convertMediaCopy} disabled={mediaBusy}>Convert a copy</button>
        {/if}
        <p class="note">Writes a new file. The original media is never changed.</p>
      </div>
    </aside>
  {/if}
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
  .rail-gap{height:12px}
  .rail-tool:disabled{opacity:.45;cursor:default}
  .imagepanel{
    width:260px;flex:none;display:flex;flex-direction:column;min-height:0;
    background:var(--bg-surface);border-left:1px solid var(--border-subtle);
  }
  .imagepanel-head{height:52px;flex:none;display:flex;align-items:center;gap:8px;padding:0 8px 0 16px;border-bottom:1px solid var(--border-subtle)}
  .imagepanel-head h2{flex:1;margin:0;font-size:var(--text-base);font-weight:500}
  .imagepanel-body{padding:16px;overflow:auto}
  .field{display:block;margin:0 0 12px;font-size:var(--text-xs);color:var(--text-secondary)}
  .field input,.field select{
    display:block;width:100%;height:36px;margin-top:4px;padding:4px 8px;
    border:1px solid var(--border-strong);border-radius:var(--radius-control);
    background:var(--bg-surface);color:var(--text-primary);font:400 var(--text-sm)/1.4 var(--font-ui);
  }
  .field input[type=range]{height:auto;padding:0;border:0;background:transparent}
  .field-value{float:right;color:var(--text-secondary)}
  .checkline{display:flex;align-items:center;gap:8px;margin:0 0 12px;font-size:var(--text-sm)}
  .filecanvas{flex:1;min-width:0;overflow:auto;padding:24px}
  .imagewrap{display:flex;justify-content:center;align-items:flex-start;min-height:100%}
  .imagewrap img{display:block;max-width:none;height:auto;border:1px solid var(--border-strong);background:var(--paper)}
  .sheet-tabs{display:flex;flex-wrap:wrap;gap:2px;margin:0 0 10px}
  .sheet-tab{
    height:30px;padding:0 10px;border:1px solid transparent;border-radius:var(--radius-control);
    background:transparent;font:inherit;font-size:var(--text-xs);color:var(--text-secondary);cursor:pointer;
  }
  .sheet-tab:hover{color:var(--text-primary);background:var(--bg-subtle)}
  .sheet-tab.active{background:var(--bg-surface);border-color:var(--border-subtle);color:var(--text-primary);font-weight:500}
  .tablewrap{overflow:auto;background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:var(--radius-panel)}
  .cell-input{
    width:100%;min-width:120px;padding:0;border:0;background:transparent;
    font:inherit;color:inherit;outline:none;
  }
  .cell-input.header{font-weight:500;color:var(--text-secondary)}
  .cell-input:focus{outline:2px solid var(--focus-ring);outline-offset:2px}
  .documenttext{
    max-width:760px;margin:0;padding:28px 32px;background:var(--bg-surface);
    border:1px solid var(--border-subtle);border-radius:var(--radius-panel);
    font:400 var(--text-sm)/1.75 var(--font-doc);color:var(--text-primary);
    white-space:pre-wrap;overflow-wrap:anywhere;
  }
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
  .entry-list li{display:flex;align-items:center;gap:12px;padding:7px 8px;border-radius:var(--radius-control)}
  .entry-list li:hover{background:var(--bg-subtle)}
  .entry-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .entry-size{flex:none;font-size:var(--text-xs);color:var(--text-secondary);font-variant-numeric:tabular-nums}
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
  @media (max-width:880px){
    .imagepanel{width:232px}
  }
  @media (max-width:720px){
    .fileworkspace{flex-direction:column}
    .filerail{width:100%;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;border-right:0;border-bottom:1px solid var(--border-subtle)}
    .rail-title,.rail-note{display:none}
    .file-actions{flex-direction:row;flex-wrap:wrap;margin:0}
    .imagepanel{width:100%;border-left:0;border-top:1px solid var(--border-subtle)}
  }
</style>
