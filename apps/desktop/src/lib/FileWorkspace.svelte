<script lang="ts">
  import TableWorkspace from "./workspaces/table/TableWorkspace.svelte";
  import TextWorkspace from "./workspaces/text/TextWorkspace.svelte";
  import FontWorkspace from "./workspaces/font/FontWorkspace.svelte";
  import DocumentWorkspace from "./workspaces/document/DocumentWorkspace.svelte";
  import ArchiveWorkspace from "./workspaces/archive/ArchiveWorkspace.svelte";
  import ImageWorkspace from "./workspaces/image/ImageWorkspace.svelte";
  import { setUnsaved } from "./platform/tauri/closeGuard";
  import { describeWrite, inDefaultFolder } from "./platform/tauri/paths";
  import { copyFile, invokeSave, writtenActions, type HostContext } from "./platform/tauri/hostSupport";
  import { createImageHost } from "./platform/tauri/imageHost";
  import { createTableHost } from "./platform/tauri/tableHost";
  import { createTextHost } from "./platform/tauri/textHost";
  import { createFontHost } from "./platform/tauri/fontHost";
  import { createDocumentHost } from "./platform/tauri/documentHost";
  import { createArchiveHost } from "./platform/tauri/archiveHost";
  import { workspaceName } from "./vocabulary";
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
    onNotify(`Saved ${describeWrite(info.path)}.`, writtenActions(hostContext, info.path));
    return true;
  }
  export let onNotify: (message: string, actions?: ToastAction[]) => void = () => {};
  /** Image Undo/Redo and edited state, for the menu bar. */
  export let onHistory: (state: { undo: string | null; redo: string | null; edited: boolean }) => void = () => {};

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

  $: ext = (doc.ext || doc.name.split(".").pop() || "").toLowerCase();
  $: kindLabel = workspaceName(doc.kind);

  // The native hosts read `doc` and `ext` through these getters, so they see the current values.
  const hostContext: HostContext = {
    get doc() {
      return doc;
    },
    get ext() {
      return ext;
    },
    onNotify: (message, actions) => onNotify(message, actions),
    onUnsaved: (source, unsaved) => setUnsaved(source, unsaved),
    saveUntitled: (write, extension) => saveUntitled(write, extension),
  };

  const imageHost = createImageHost(hostContext);
  const tableHost = createTableHost(hostContext);
  const textHost = createTextHost(hostContext);
  const fontHost = createFontHost(hostContext);
  const documentHost = createDocumentHost(hostContext);
  const archiveHost = createArchiveHost(hostContext);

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
      await copyFile(hostContext);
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
    else await copyFile(hostContext);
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
</style>
