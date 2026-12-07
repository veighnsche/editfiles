<script lang="ts">
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { formatBytes } from "./format";
  import { canStripMetadata, describeRemovedMetadata, STRIP_UNSUPPORTED } from "./workspaces/image/metadata";
  import { openMenu } from "./menu";
  import TableWorkspace from "./workspaces/table/TableWorkspace.svelte";
  import TextWorkspace from "./workspaces/text/TextWorkspace.svelte";
  import FontWorkspace from "./workspaces/font/FontWorkspace.svelte";
  import DocumentWorkspace from "./workspaces/document/DocumentWorkspace.svelte";
  import ArchiveWorkspace from "./workspaces/archive/ArchiveWorkspace.svelte";
  import ImageWorkspace from "./workspaces/image/ImageWorkspace.svelte";
  import type {
    TableHost,
    TextHost,
    FontHost,
    DocumentHost,
    ArchiveHost,
    ImageHost,
    ImageSnapshot,
    TableData,
  } from "./workspaces/contracts";
  import { setUnsaved } from "./platform/tauri/closeGuard";
  import { besideSource, describeWrite, folderOf, inDefaultFolder, openInEditFiles, openWithDefaultApp, revealPath, writtenFileActions } from "./platform/tauri/paths";
  import { withLineEnding, type TextDescription } from "./workspaces/text/textFormat";
  import { copyName, exportName, revealLabel, workspaceName } from "./vocabulary";
  import type { ToastAction } from "./workspaces/capabilities";

  type Props = {
    path: string;
    name: string;
    kind: string;
    ext?: string;
    size: string;
    detail?: string;
    entries?: string[];
    untitled?: boolean;
  };

  export let doc: Props;
  /** An untitled document was saved to `info.path` and is now that file. */
  export let onAdopt: (info: { path: string; name: string; size: number }) => void = () => {};

  /**
   * First Save of an untitled document: ask where, write it there with `write`, and make
   * that file this window's document. Resolves false when the user cancels.
   */
  async function saveUntitled(write: (destination: string) => Promise<void>, extension: string): Promise<boolean> {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const destination = await save({
      defaultPath: inDefaultFolder(doc.name),
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (typeof destination !== "string") return false;
    await write(destination);
    const info = await invokeSave<{ path: string; name: string; size: number }>("adopt_untitled", { path: destination });
    onAdopt(info);
    onNotify(`Saved ${describeWrite(info.path)}.`, after(info.path));
    return true;
  }
  export let onNotify: (message: string, actions?: ToastAction[]) => void = () => {};
  /** Image Undo/Redo and edited state, for the menu bar. */
  export let onHistory: (state: { undo: string | null; redo: string | null; edited: boolean }) => void = () => {};

  /** Toast actions after writing `path`: Open and Show in Finder. */
  const after = (path: string) => writtenFileActions(path, { onError: (message) => onNotify(message) });

  type Saveable = { save: () => Promise<boolean>; saveCopy: () => Promise<void>; revert: () => Promise<void> };
  let tableWorkspace:
    | (Saveable & {
        exportCsv: (name?: string) => Promise<void>;
        undo: () => void;
        redo: () => void;
        find: () => Promise<void>;
        runTransform: (id: string) => void;
      })
    | undefined;
  let archiveWorkspace: { runTool: (id: string) => void } | undefined;
  let documentWorkspace: { exportText: () => Promise<void> } | undefined;
  let textWorkspace: (Saveable & { find: (replace?: boolean) => Promise<void>; runTransform: (id: string) => void }) | undefined;
  let imageWorkspace:
    | (Saveable & {
        undoActive: () => void;
        redoActive: () => void;
        setMode: (mode: "fit" | "actual") => void;
        runTool: (id: string) => void;
        openExport: () => void;
      })
    | undefined;

  async function invokeSave<T>(command: string, args: Record<string, unknown>): Promise<T> {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<T>(command, args);
  }

  /** Put the opened version back on disk if this session saved over it. */
  async function revertOnDisk() {
    try {
      await invokeSave<boolean>("revert_to_original", { path: doc.path });
    } catch (error) {
      throw new Error(typeof error === "string" ? error : "The original could not be restored.");
    }
  }

  function utf8Base64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    const chunk = 0x8000;
    for (let index = 0; index < bytes.length; index += chunk) {
      binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
    }
    return btoa(binary);
  }

  function saveError(error: unknown, fallback: string): never {
    throw new Error(typeof error === "string" ? error : error instanceof Error ? error.message : fallback);
  }

  $: ext = (doc.ext || doc.name.split(".").pop() || "").toLowerCase();
  $: kindLabel = workspaceName(doc.kind);

  function imageExt(format: string): string {
    const value = format.toLowerCase();
    if (value === "jpeg") return "jpg";
    if (value === "tiff") return "tiff";
    return value || "png";
  }

  function imageSnapshot(result: {
    path: string;
    format: string;
    width: number;
    height: number;
    bytes: number;
  }): ImageSnapshot {
    return {
      ref: convertFileSrc(result.path),
      saveRef: result.path,
      width: result.width,
      height: result.height,
      format: result.format,
      ext: imageExt(result.format),
      bytes: result.bytes,
    };
  }

  const imageHost: ImageHost = {
    async open() {
      if (ext === "psd") {
        throw new Error(
          "PSD files are recognised, but preview and editing are not supported yet. The original is unchanged.",
        );
      }
      const { invoke } = await import("@tauri-apps/api/core");
      const info = await invoke<{
        path: string;
        format: string;
        width: number;
        height: number;
        bytes: number;
      }>("inspect_image", { path: doc.path });
      const workingExt = imageExt(info.format);
      return {
        ref: convertFileSrc(info.path),
        saveRef: info.path,
        originalRef: doc.path,
        width: info.width,
        height: info.height,
        format: info.format,
        ext: workingExt,
        bytes: info.bytes,
        note:
          info.format === "SVG"
            ? "SVG is rasterized for preview and editing. The original vector file is untouched."
            : info.format === "HEIC"
              ? "HEIC is decoded locally for preview and editing. The original is untouched."
              : undefined,
      };
    },
    async edit(base, edit) {
      setUnsaved("image", true);
      const { invoke } = await import("@tauri-apps/api/core");
      let result: {
        path: string;
        format: string;
        width: number;
        height: number;
        bytes: number;
      };
      if (edit.kind === "resize") {
        result = await invoke("resize_image", {
          source: base.saveRef,
          destination: null,
          width: edit.mode === "pixels" ? edit.width : null,
          height: edit.mode === "pixels" ? edit.height : null,
          percent: edit.mode === "percent" ? edit.percent : null,
          preserveAspect: edit.lock,
          format: null,
          quality: null,
        });
      } else if (edit.kind === "crop") {
        result = await invoke("crop_image", {
          source: base.saveRef,
          destination: null,
          x: edit.x,
          y: edit.y,
          width: edit.width,
          height: edit.height,
          format: null,
          quality: null,
        });
      } else if (edit.kind === "rotate") {
        result = await invoke("rotate_image", {
          source: base.saveRef,
          destination: null,
          quarterTurns: edit.turns,
          flipHorizontal: edit.flipX ?? false,
          flipVertical: edit.flipY ?? false,
          format: null,
          quality: null,
        });
      } else if (edit.kind === "compress") {
        result = await invoke("compress_image", { source: base.saveRef, quality: edit.quality });
      } else {
        result = await invoke("encode_image", {
          source: base.saveRef,
          destination: null,
          format: edit.format,
          quality: edit.quality,
        });
      }
      return imageSnapshot(result);
    },
    async estimate(base, edit) {
      const { invoke } = await import("@tauri-apps/api/core");
      if (edit.kind === "compress") {
        return (await invoke<{ bytes: number }>("compress_image", { source: base.saveRef, quality: edit.quality })).bytes;
      }
      if (edit.kind === "encode") {
        return (
          await invoke<{ bytes: number }>("encode_image", {
            source: base.saveRef,
            destination: null,
            format: edit.format,
            quality: edit.quality,
          })
        ).bytes;
      }
      return base.bytes;
    },
    async exportCopy(base, edit, suggestedName) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(doc.path, suggestedName),
        filters: [{ name: edit.format.toUpperCase(), extensions: [edit.format] }],
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ path: string; bytes: number }>("encode_image", {
        source: base.saveRef,
        destination,
        format: edit.format,
        quality: edit.quality,
      });
      onNotify(`Exported ${describeWrite(result.path)} (${formatBytes(result.bytes)}).`, after(result.path));
    },
    async stripMetadata(base) {
      setUnsaved("image", true);
      if (!canStripMetadata(base.ext)) throw new Error(STRIP_UNSUPPORTED);
      const extension = base.ext === "jpeg" ? "jpg" : base.ext;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{
        path: string;
        beforeBytes: number;
        afterBytes: number;
        removed: string[];
      }>("strip_image_metadata", { source: base.saveRef, destination: null });
      return {
        ref: convertFileSrc(result.path),
        saveRef: result.path,
        width: base.width,
        height: base.height,
        format: base.format,
        ext: extension,
        bytes: result.afterBytes,
        note: describeRemovedMetadata(result.removed),
      };
    },
    async saveCopy(base, suggestedName) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(doc.path, suggestedName),
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("copy_file", {
        source: base.originalRef ?? base.saveRef,
        destination,
      });
      setUnsaved("image", false);
      onNotify(`Saved ${describeWrite(destination)} (${formatBytes(bytes)}).`, after(destination));
    },
    async save(base) {
      const same = (a: string) => (a === "jpeg" ? "jpg" : a === "tif" ? "tiff" : a);
      if (same(base.ext) !== same(ext)) {
        // The working image is in another format (a conversion, HEIC or SVG): keep the
        // original and write the result as a new file.
        await imageHost.saveCopy(base, copyName(doc.name, base.ext));
        return false;
      }
      try {
        await invokeSave<number>("replace_with_working", { path: doc.path, source: base.saveRef });
      } catch (error) {
        saveError(error, "The image could not be saved.");
      }
      setUnsaved("image", false);
      onNotify(`Saved ${doc.name}.`);
      return true;
    },
    async revert() {
      await revertOnDisk();
      setUnsaved("image", false);
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
    notify(message) {
      onNotify(message);
    },
  };

  // Native tables and text are read from disk each time and edits are exported
  // explicitly, so the close guard compares the live content with what was last read
  // or saved to know whether closing would lose anything.
  let tableBaseline = "";
  let tableCurrent = "";
  // A transform that reaches past the preview changes the sheet's base, so it counts too.
  const tableSignature = (sheets: { rows: string[][]; base?: string | null }[]) =>
    JSON.stringify(sheets.map((sheet) => [sheet.rows, sheet.base ?? null]));

  const tableHost: TableHost = {
    async readTable() {
      const { invoke } = await import("@tauri-apps/api/core");
      const data = await invoke<TableData>("read_table", { path: doc.path });
      tableBaseline = tableCurrent = tableSignature(data.sheets);
      return data;
    },
    async loadWorking() {
      return null;
    },
    async saveWorking(working) {
      tableHost.noteChange?.(working);
    },
    noteChange(working) {
      tableCurrent = tableSignature(working.sheets);
      setUnsaved("table", tableCurrent !== tableBaseline);
    },
    async exportCsv(rows, _delimiter, suggestedName, sheet, base) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(doc.path, suggestedName.replace(/\.(tsv|csv)$/, ".csv")),
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (typeof destination !== "string") return false;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("write_table_csv", {
        destination,
        rows,
        source: doc.path,
        sheet,
        base: base ?? null,
      });
      tableBaseline = tableCurrent;
      setUnsaved("table", false);
      onNotify(`Exported ${describeWrite(destination)} (${formatBytes(bytes)}).`, after(destination));
      return true;
    },
    async exportAllCsv(list) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const folder = await open({ directory: true, defaultPath: folderOf(doc.path) || undefined, title: "Export every sheet as CSV into…" });
      if (typeof folder !== "string") return false;
      const { invoke } = await import("@tauri-apps/api/core");
      const { join } = await import("@tauri-apps/api/path");
      let first = "";
      for (const item of list) {
        const destination = await invoke<string>("available_file_path", { path: await join(folder, item.name) });
        await invoke<number>("write_table_csv", { destination, rows: item.rows, source: doc.path, sheet: item.sheet ?? null, base: item.base ?? null });
        first ||= destination;
      }
      onNotify(`Exported ${list.length} CSV files to ${describeWrite(first).replace(/^.* in /, "")}.`, after(first));
      return true;
    },
    async transform({ sheet, rows, truncated, base, op, dryRun }) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("transform_table", { path: doc.path, sheet, rows, truncated, base, op, dryRun: !!dryRun });
    },
    async convert({ sheet, rows, truncated, base, format, options, name }) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const extension = name.split(".").pop() ?? "csv";
      const destination = await save({
        defaultPath: besideSource(doc.path, name),
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      });
      if (typeof destination !== "string") return false;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("convert_table", {
        destination,
        rows,
        source: doc.path,
        sheet: truncated || base ? sheet : null,
        base: base ?? null,
        format,
        options,
      });
      onNotify(`Exported ${describeWrite(destination)} (${formatBytes(bytes)}).`, after(destination));
      return true;
    },
    async convertPreview(rows, format, options) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string>("convert_table_preview", { rows, format, options });
    },
    async columnStats({ sheet, rows, truncated, base, header, decimalComma }) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("table_column_stats", { path: doc.path, sheet, rows, truncated, base, header, decimalComma });
    },
    async saveWorkbook(list, options) {
      const { invoke } = await import("@tauri-apps/api/core");
      const sheets = list.map((item) => ({ name: item.name, rows: item.rows, sheet: item.sheet ?? null, base: item.base ?? null }));
      if (ext === "xlsx" && !doc.untitled) {
        try {
          await invokeSave<number>("save_workbook_in_place", { path: doc.path, sheets, options });
        } catch (error) {
          saveError(error, "The workbook could not be saved.");
        }
        tableBaseline = tableCurrent;
        setUnsaved("table", false);
        onNotify(`Saved ${doc.name}.`);
        return true;
      }
      // XLS and ODS can't be written: Save writes a new XLSX beside it and keeps the original.
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(doc.path, exportName(doc.name, "xlsx")),
        filters: [{ name: "XLSX", extensions: ["xlsx"] }],
      });
      if (typeof destination !== "string") return false;
      const bytes = await invoke<number>("write_table_workbook", { destination, source: doc.path, sheets, options });
      onNotify(`Exported ${describeWrite(destination)} (${formatBytes(bytes)}).`, after(destination));
      return false;
    },
    async pickTables(multiple) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        multiple,
        defaultPath: folderOf(doc.path) || undefined,
        filters: [{ name: "Spreadsheets", extensions: ["csv", "tsv", "xlsx", "xls", "ods"] }],
      });
      const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
      const { invoke } = await import("@tauri-apps/api/core");
      const out = [];
      for (const path of paths) {
        const name = path.split(/[\\/]/).pop() ?? path;
        try {
          out.push({ id: path, name, columns: await invoke<string[]>("read_table_first_row", { path }) });
        } catch (error) {
          onNotify(`${name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return out;
    },
    async combinePreview({ sheet, rows, truncated, base, header, files, op }) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("combine_tables_preview", { path: doc.path, sheet, rows, truncated, base, header, files, op });
    },
    async combine({ sheet, rows, truncated, base, header, files, op }) {
      const { invoke } = await import("@tauri-apps/api/core");
      let destination: string | null = null;
      if (op.kind !== "split") {
        // One new file: ask where, next to the original by default.
        const extension = ext === "csv" || ext === "tsv" ? ext : "xlsx";
        const stem = doc.name.replace(/\.[^.]+$/, "");
        const { save } = await import("@tauri-apps/plugin-dialog");
        const picked = await save({
          defaultPath: besideSource(doc.path, `${stem} ${op.kind === "append" ? "appended" : "merged"}.${extension}`),
          filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
        });
        if (typeof picked !== "string") return false;
        destination = picked;
      }
      const written = await invoke<{ folder: string | null; files: string[] }>("combine_tables_write", {
        path: doc.path, sheet, rows, truncated, base, header, files, op, destination,
      });
      if (written.folder) {
        const folder = written.folder;
        const reveal: ToastAction = {
          label: revealLabel(document.documentElement.dataset.os ?? "macos"),
          run: () => void revealPath(folder, (message) => onNotify(message)),
        };
        onNotify(`Wrote ${written.files.length} files to ${describeWrite(folder)}.`, [reveal]);
      } else if (written.files[0]) {
        onNotify(`Exported ${describeWrite(written.files[0])}.`, after(written.files[0]));
      }
      return true;
    },
    async ask(message, okLabel) {
      const { ask } = await import("@tauri-apps/plugin-dialog");
      return ask(message, { title: "Save as XLSX", kind: "warning", okLabel, cancelLabel: "Cancel" });
    },
    async save(rows, _delimiter, sheet, base) {
      if (doc.untitled) {
        const saved = await saveUntitled(async (destination) => {
          await invokeSave<number>("write_table_csv", { destination, rows, source: doc.path, sheet: sheet ?? null, base: base ?? null });
        }, "csv");
        if (saved) {
          tableBaseline = tableCurrent;
          setUnsaved("table", false);
        }
        return saved;
      }
      if (ext !== "csv" && ext !== "tsv") {
        // Workbooks have no writer: Save exports the sheet as CSV and keeps the original.
        await tableHost.exportCsv(rows, ",", exportName(doc.name, "csv"), sheet, base);
        return false;
      }
      try {
        await invokeSave<number>("save_table_in_place", { path: doc.path, rows, sheet: sheet ?? null, base: base ?? null });
      } catch (error) {
        saveError(error, "The spreadsheet could not be saved.");
      }
      tableBaseline = tableCurrent;
      setUnsaved("table", false);
      onNotify(`Saved ${doc.name}.`);
      return true;
    },
    async revert() {
      await revertOnDisk();
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
    notify(message) {
      onNotify(message);
    },
  };

  let textBaseline = "";
  let textDescription: TextDescription | null = null;
  // UTF-8, LF or CRLF chosen with the Transform menu: how the next Save writes the file.
  let textFormat: { utf8?: boolean; lineEnding?: "LF" | "CRLF" } = {};
  let textCurrent = "";
  const textUnsaved = () => textCurrent !== textBaseline || !!textFormat.utf8 || !!textFormat.lineEnding;

  const textHost: TextHost = {
    async readText() {
      const { invoke } = await import("@tauri-apps/api/core");
      const text = (await invoke<string>("read_text_file", { path: doc.path })).replace(/\r\n?/g, "\n");
      textBaseline = text;
      textCurrent = text;
      return text;
    },
    async loadWorking() {
      return null;
    },
    async saveWorking(text) {
      textCurrent = text;
      setUnsaved("text", textUnsaved());
    },
    async validateText(text, format) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("validate_text", { text, format });
    },
    async convertTextPreview(text, from, to, title) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string>("convert_text_preview", { text, from, to, title });
    },
    async convertText({ text, from, to, name, title }) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const extension = name.split(".").pop() ?? to;
      const destination = await save({
        defaultPath: besideSource(doc.path, name),
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      });
      if (typeof destination !== "string") return false;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("convert_text", { destination, source: doc.path, text, from, to, title });
      onNotify(`Exported ${describeWrite(destination)} (${formatBytes(bytes)}).`, after(destination));
      return true;
    },
    async markdownHtml(text) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string>("markdown_preview_html", { text });
    },
    setSaveFormat(format) {
      textFormat = { ...format };
      setUnsaved("text", textUnsaved());
    },
    async transformText(text, op) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("transform_text", { text, op });
    },
    noteChange(text) {
      textCurrent = text;
      setUnsaved("text", textUnsaved());
    },
    async saveCopy(text, suggestedName) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({ defaultPath: besideSource(doc.path, suggestedName) });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const written = await invoke<number>("write_base64_file", {
        destination,
        data: utf8Base64(withLineEnding(text, textFormat.lineEnding ?? textDescription?.lineEnding)),
        source: doc.path,
      });
      textBaseline = text;
      setUnsaved("text", false);
      onNotify(`Saved ${describeWrite(destination)} (${formatBytes(written)}).`, after(destination));
    },
    async save(text) {
      if (doc.untitled) {
        const saved = await saveUntitled(async (destination) => {
          await invokeSave<number>("write_base64_file", { destination, data: utf8Base64(text), source: doc.path });
        }, ext || "txt");
        if (saved) {
          textBaseline = text;
          setUnsaved("text", false);
        }
        return saved;
      }
      let result: { bytes: number; convertedToUtf8: boolean } | undefined;
      try {
        result = await invokeSave("save_text_in_place", { path: doc.path, text, utf8: !!textFormat.utf8, lineEnding: textFormat.lineEnding ?? null });
      } catch (error) {
        saveError(error, "The file could not be saved.");
      }
      textBaseline = text;
      setUnsaved("text", false);
      onNotify(
        result?.convertedToUtf8
          ? `Saved ${doc.name} as UTF-8, because some characters do not fit its old encoding.`
          : `Saved ${doc.name}.`,
      );
      return true;
    },
    async revert() {
      await revertOnDisk();
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
    notify(message) {
      onNotify(message);
    },
    async describeText() {
      if (doc.untitled) return { encoding: "UTF-8", lineEnding: "LF" };
      const { invoke } = await import("@tauri-apps/api/core");
      textDescription = await invoke<TextDescription>("describe_text_file", { path: doc.path });
      return textDescription;
    },
  };

  const revealText = revealLabel(document.documentElement.dataset.os ?? "macos");

  const fontHost: FontHost = {
    async fontUrl() {
      return convertFileSrc(doc.path);
    },
    async install() {
      const { ask } = await import("@tauri-apps/plugin-dialog");
      const confirmed = await ask(
        `Install ${doc.name} for your user account? Apps can use it after they restart.`,
        { title: "Install Font", kind: "info", okLabel: "Install", cancelLabel: "Cancel" },
      );
      if (!confirmed) return "";
      const { invoke } = await import("@tauri-apps/api/core");
      const installed = await invoke<string>("install_font", { path: doc.path });
      const message = `Installed ${doc.name} in your Fonts folder.`;
      onNotify(message, [{ label: revealText, run: () => void revealPath(installed, (text) => onNotify(text)) }]);
      return message;
    },
    async reveal() {
      await revealPath(doc.path, (message) => onNotify(message));
    },
    revealLabel: revealText,
    notify(message) {
      onNotify(message);
    },
  };

  const documentHost: DocumentHost = {
    async readText() {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string>("read_document_text", { path: doc.path });
    },
    async openExternally() {
      await openWithDefaultApp(doc.path, (message) => onNotify(message));
    },
    async reveal() {
      await revealPath(doc.path, (message) => onNotify(message));
    },
    revealLabel: revealText,
    async exportText(text) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(doc.path, exportName(doc.name, "txt")),
        filters: [{ name: "Plain text", extensions: ["txt"] }],
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const written = await invoke<number>("write_base64_file", { destination, data: utf8Base64(text), source: doc.path });
      onNotify(`Exported ${describeWrite(destination)} (${formatBytes(written)}).`, after(destination));
    },
    notify(message) {
      onNotify(message);
    },
  };

  const archiveHost: ArchiveHost = {
    async list() {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("list_archive", { path: doc.path });
    },
    async extract(options = {}) {
      let destination: string | null = null;
      if (options.ask) {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const chosen = await open({ directory: true, defaultPath: folderOf(doc.path) || undefined });
        if (typeof chosen !== "string") throw new DOMException("Cancelled", "AbortError");
        destination = chosen;
      }
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ destination: string; files: number; bytes: number }>("extract_archive", {
        path: doc.path,
        destination,
        only: options.only?.length ? options.only : null,
      });
      const summary = `Extracted ${result.files} file${result.files === 1 ? "" : "s"} (${formatBytes(result.bytes)}) to ${describeWrite(result.destination)}.`;
      const reveal: ToastAction = {
        label: revealLabel(document.documentElement.dataset.os ?? "macos"),
        run: () => void revealPath(result.destination, (message) => onNotify(message)),
      };
      onNotify(summary, [reveal]);
      return summary;
    },
    async openEntry(name) {
      const { appCacheDir, join } = await import("@tauri-apps/api/path");
      const destination = await join(await appCacheDir(), "archive-open", `${Date.now()}`);
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("extract_archive", { path: doc.path, destination, only: [name] });
      await openInEditFiles(await join(destination, name), (message) => onNotify(message));
    },
    async saveCopy() {
      await copyFile();
    },
  };

  async function copyFile() {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dot = doc.name.lastIndexOf(".");
      const stem = dot >= 0 ? doc.name.slice(0, dot) : doc.name;
      const extension = dot >= 0 ? doc.name.slice(dot + 1) : "bin";
      const destination = await save({
        defaultPath: besideSource(doc.path, copyName(doc.name, extension)),
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("copy_file", {
        source: doc.path,
        destination,
      });
      onNotify(`Saved ${describeWrite(destination)} (${formatBytes(bytes)}).`, after(destination));
    } catch (error) {
      onNotify(
        typeof error === "string" ? error : "The copy could not be written.",
      );
    }
  }

  function editor(): Saveable | undefined {
    if (doc.kind === "text") return textWorkspace;
    if (doc.kind === "table") return tableWorkspace;
    if (doc.kind === "image") return imageWorkspace;
    return undefined;
  }

  /** Save (⌘S): into the open file where its format allows, else a copy. */
  export async function save(): Promise<boolean> {
    const workspace = editor();
    if (!workspace) {
      await copyFile();
      return false;
    }
    try {
      return await workspace.save();
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "The file could not be saved.");
      return false;
    }
  }

  /** Save a Copy… (⇧⌘S): a new file with the current content. */
  export async function saveCopy() {
    const workspace = editor();
    if (workspace) await workspace.saveCopy();
    else await copyFile();
  }

  /** Export… (⇧⌘E): another format. Spreadsheets export CSV; others write a copy. */
  export async function exportFile() {
    if (doc.kind === "table") await tableWorkspace?.exportCsv();
    else if (doc.kind === "image") imageWorkspace?.openExport();
    else if (doc.kind === "document") await documentWorkspace?.exportText();
    else await saveCopy();
  }

  /** Revert to Original: drop the edits and put the opened version back. */
  export async function revert() {
    try {
      await editor()?.revert();
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "The original could not be restored.");
    }
  }

  export function canSave(): boolean {
    return Boolean(editor());
  }

  export function undo() {
    if (doc.kind === "image") imageWorkspace?.undoActive();
    if (doc.kind === "table") tableWorkspace?.undo();
  }

  export function redo() {
    if (doc.kind === "image") imageWorkspace?.redoActive();
    if (doc.kind === "table") tableWorkspace?.redo();
  }

  /** Find… (⌘F) and Find and Replace… (⌥⌘F) in spreadsheets and text. */
  export function canFind(): boolean {
    return doc.kind === "table" || doc.kind === "text";
  }

  export function find(replace = false) {
    if (doc.kind === "table") void tableWorkspace?.find();
    if (doc.kind === "text") void textWorkspace?.find(replace);
  }

  /** A Transform menu item (docs/REDESIGN.md 9), for Spreadsheet and Text. */
  export function runTransform(id: string) {
    if (doc.kind === "table") tableWorkspace?.runTransform(id);
    else if (doc.kind === "text") textWorkspace?.runTransform(id);
  }

  export function runTool(id: string) {
    if (doc.kind === "image") imageWorkspace?.runTool(id);
    else if (doc.kind === "archive") archiveWorkspace?.runTool(id);
  }

  /** View > Actual Size / Zoom to Fit, where the workspace supports them. */
  export function zoomModes(): string[] {
    return doc.kind === "image" ? ["actual", "fit"] : [];
  }

  export function zoom(mode: string) {
    if (doc.kind === "image" && (mode === "actual" || mode === "fit")) imageWorkspace?.setMode(mode);
  }

</script>

{#if doc.kind === "image"}
  <ImageWorkspace
    bind:this={imageWorkspace}
    doc={{ id: doc.path || doc.name, name: doc.name, ext, size: doc.size }}
    host={imageHost}
    showFooter={false}
    {onHistory}
  />
{:else}
<section class="fileworkspace">
  <aside class="filerail" aria-label={`${kindLabel} tools`}>
    <p class="rail-title">{kindLabel}</p>
    <p class="file-detail">{doc.detail || ext.toUpperCase()}</p>
    <p class="file-detail">{doc.size}</p>

    <p class="rail-note">Everything stays on this computer.</p>
  </aside>

  <div class="filecanvas">
    {#if doc.kind === "table"}
      <TableWorkspace
        bind:this={tableWorkspace}
        doc={{ id: doc.path || doc.name, name: doc.name, ext }}
        host={tableHost}
        showFooter={false}
      />
    {:else if doc.kind === "text"}
      <TextWorkspace
        bind:this={textWorkspace}
        doc={{ id: doc.path || doc.name, name: doc.name, ext }}
        host={textHost}
        showFooter={false}
      />
    {:else if doc.kind === "archive"}
      <ArchiveWorkspace
        bind:this={archiveWorkspace}
        doc={{ id: doc.path || doc.name, name: doc.name, ext }}
        host={archiveHost}
        showFooter={false}
      />
    {:else if doc.kind === "font"}
      <FontWorkspace
        doc={{ id: doc.path || doc.name, name: doc.name, ext, size: doc.size }}
        host={fontHost}
        showFooter={false}
      />
    {:else if doc.kind === "document"}
      <DocumentWorkspace
        bind:this={documentWorkspace}
        doc={{ id: doc.path || doc.name, name: doc.name, ext }}
        host={documentHost}
        showFooter={false}
      />
    {:else}
      <div class="empty inspector">
        <p class="empty-title">{doc.name}</p>
        <p>{doc.detail || "Unsupported format"}</p>
        <dl>
          <div><dt>Format</dt><dd>{ext.toUpperCase() || "Unknown"}</dd></div>
          <div><dt>Size</dt><dd>{doc.size}</dd></div>
          <div><dt>Source</dt><dd>Local file. The original is untouched.</dd></div>
        </dl>
        <p class="status">This format does not have an editing engine yet. The original is untouched.</p>
      </div>
    {/if}
  </div>

</section>
{/if}

<style>
  .fileworkspace{flex:1;min-height:0;display:flex;background:var(--bg-canvas)}
  .filerail{
    width:200px;flex:none;overflow:auto;padding:16px 12px;
    background:var(--bg-surface);border-right:1px solid var(--border-subtle);
  }
  .rail-title{margin:0 0 6px;font-size:var(--text-xs);font-weight:500;color:var(--text-secondary)}
  .file-detail{margin:0 0 4px;font-size:var(--text-xs);color:var(--text-secondary)}
  .rail-note{margin:18px 0 0;font-size:var(--text-xs);line-height:1.5;color:var(--text-secondary)}
  .filecanvas{flex:1;min-width:0;overflow:auto;padding:24px;display:flex;flex-direction:column}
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
  }
  @media (max-width:720px){
    .fileworkspace{flex-direction:column}
    .filerail{width:100%;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;border-right:0;border-bottom:1px solid var(--border-subtle)}
    .rail-title,.rail-note{display:none}
  }
</style>
