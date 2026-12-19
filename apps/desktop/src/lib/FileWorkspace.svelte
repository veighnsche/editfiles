<script lang="ts">
  import { onMount } from "svelte";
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
        copyAll: () => Promise<void>;
        runTransform: (id: string) => void;
      })
    | undefined;
  let archiveWorkspace: { runTool: (id: string) => void } | undefined;
  let documentWorkspace:
    | {
        exportText: () => Promise<void>;
        copyAll: () => Promise<void>;
        zoomIn: () => void;
        zoomOut: () => void;
        actualSize: () => void;
      }
    | undefined;
  let textWorkspace:
    | (Saveable & {
        find: (replace?: boolean) => Promise<void>;
        goToLine: () => Promise<void>;
        copyAll: () => Promise<void>;
        reloadFromDisk: () => Promise<boolean>;
        jumpToLine: (line: number) => void;
        zoomIn: () => void;
        zoomOut: () => void;
        actualSize: () => void;
        runTransform: (id: string) => void;
      })
    | undefined;
  let imageWorkspace:
    | (Saveable & {
        undoActive: () => void;
        redoActive: () => void;
        setMode: (mode: "fit" | "actual") => void;
        copyImage: () => Promise<void>;
        runTool: (id: string) => void;
        openExport: () => void;
      })
    | undefined;

  $: ext = (doc.ext || doc.name.split(".").pop() || "").toLowerCase();
  $: kindLabel = workspaceName(doc.kind);

  // ---- Collapsible Inspector rail ----
  const INSPECTOR_KEY = "ef-inspector-open";
  let inspectorOpen = false;
  let inspectorInfo: { size: number; modifiedMs: number; createdMs: number | null; readOnly: boolean } | null = null;
  let inspectorPathLoaded = "";
  let sha256 = "";
  let shaBusy = false;
  let textSummary: {
    encoding: string;
    lineEnding: string;
    lines: number;
    words: number;
    characters: number;
    headings: { level: number; text: string; line: number }[];
  } | null = null;

  onMount(() => {
    try {
      inspectorOpen = localStorage.getItem(INSPECTOR_KEY) === "1";
    } catch {
      inspectorOpen = false;
    }
  });

  export function toggleInspector() {
    inspectorOpen = !inspectorOpen;
    try {
      if (inspectorOpen) localStorage.setItem(INSPECTOR_KEY, "1");
      else localStorage.removeItem(INSPECTOR_KEY);
    } catch {
      // Ignore storage errors.
    }
  }

  export function isInspectorOpen(): boolean {
    return inspectorOpen;
  }

  export async function reloadFromDisk(): Promise<boolean> {
    if (doc.kind === "text") {
      const reloaded = (await textWorkspace?.reloadFromDisk()) ?? false;
      if (!reloaded) return false;
    }
    inspectorPathLoaded = "";
    sha256 = "";
    if (inspectorOpen && doc.path && !doc.untitled) void loadInspectorInfo(doc.path);
    return true;
  }

  async function loadInspectorInfo(path: string) {
    if (!("__TAURI_INTERNALS__" in window)) return;
    inspectorPathLoaded = path;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      inspectorInfo = await invoke("file_inspector_info", { path });
    } catch {
      inspectorInfo = null;
    }
  }

  $: if (inspectorOpen && doc.path && !doc.untitled && inspectorPathLoaded !== doc.path) {
    sha256 = "";
    void loadInspectorInfo(doc.path);
  }

  async function computeSha256() {
    if (!doc.path || doc.untitled || shaBusy) return;
    shaBusy = true;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      sha256 = await invoke<string>("file_sha256", { path: doc.path });
    } catch {
      onNotify("Could not compute SHA-256 for this file.");
    } finally {
      shaBusy = false;
    }
  }

  async function copyInspectorValue(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      onNotify(`Copied ${label}.`);
    } catch {
      onNotify("The clipboard is not available.");
    }
  }

  function formatDateTime(ms: number): string {
    if (!ms) return "";
    return new Date(ms).toLocaleString([], {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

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

  export function goToLine() {
    if (doc.kind === "text") void textWorkspace?.goToLine();
  }

  export function copyAll() {
    if (doc.kind === "text") void textWorkspace?.copyAll();
    else if (doc.kind === "document") void documentWorkspace?.copyAll();
    else if (doc.kind === "table") void tableWorkspace?.copyAll();
    else if (doc.kind === "image") void imageWorkspace?.copyImage();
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

  /** View > Actual Size / Zoom In / Zoom Out / Zoom to Fit, where the workspace supports them. */
  export function zoomModes(): string[] {
    if (doc.kind === "image") return ["actual", "fit"];
    if (doc.kind === "text" || doc.kind === "document") return ["actual", "in", "out"];
    return [];
  }

  export function zoom(mode: string) {
    if (doc.kind === "image" && (mode === "actual" || mode === "fit")) imageWorkspace?.setMode(mode);
    else if (doc.kind === "text") {
      if (mode === "in") textWorkspace?.zoomIn();
      else if (mode === "out") textWorkspace?.zoomOut();
      else if (mode === "actual") textWorkspace?.actualSize();
    } else if (doc.kind === "document") {
      if (mode === "in") documentWorkspace?.zoomIn();
      else if (mode === "out") documentWorkspace?.zoomOut();
      else if (mode === "actual") documentWorkspace?.actualSize();
    }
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
  {#if inspectorOpen}
    <aside class="filerail" aria-label="File Info">
      <div class="rail-head">
        <p class="rail-title">File Info</p>
        <button type="button" class="rail-close" title="Hide File Info (⌘I)" aria-label="Hide File Info" onclick={toggleInspector}>×</button>
      </div>
      <dl class="rail-facts">
        <div><dt>Kind</dt><dd>{doc.detail || kindLabel}</dd></div>
        <div>
          <dt>Size</dt>
          <dd>{doc.size}{#if inspectorInfo} ({inspectorInfo.size.toLocaleString("en-US")} B){/if}</dd>
        </div>
        {#if inspectorInfo?.modifiedMs}
          <div><dt>Modified</dt><dd>{formatDateTime(inspectorInfo.modifiedMs)}</dd></div>
        {/if}
        {#if textSummary}
          <div><dt>Encoding</dt><dd>{textSummary.encoding} · {textSummary.lineEnding}</dd></div>
          <div><dt>Length</dt><dd>{textSummary.lines.toLocaleString("en-US")} lines · {textSummary.words.toLocaleString("en-US")} words</dd></div>
        {/if}
      </dl>

      {#if doc.path && !doc.untitled}
        <div class="rail-section">
          <div class="rail-section-head">
            <span>Path</span>
            <button type="button" class="rail-action" onclick={() => void copyInspectorValue(doc.path, "path")}>Copy</button>
          </div>
          <p class="rail-mono" title={doc.path}>{doc.path}</p>
        </div>

        <div class="rail-section">
          <div class="rail-section-head">
            <span>SHA-256</span>
            {#if sha256}
              <button type="button" class="rail-action" onclick={() => void copyInspectorValue(sha256, "SHA-256")}>Copy</button>
            {/if}
          </div>
          {#if sha256}
            <p class="rail-mono" title={sha256}>{sha256}</p>
          {:else}
            <button type="button" class="btn-tool rail-btn" disabled={shaBusy} onclick={() => void computeSha256()}>
              {shaBusy ? "Computing…" : "Compute SHA-256"}
            </button>
          {/if}
        </div>
      {/if}

      {#if textSummary?.headings.length}
        <div class="rail-section">
          <div class="rail-section-head"><span>Outline</span></div>
          <ul class="rail-outline">
            {#each textSummary.headings as heading}
              <li>
                <button
                  type="button"
                  class="rail-heading"
                  style:padding-left={`${(heading.level - 1) * 10 + 4}px`}
                  title={`Line ${heading.line}`}
                  onclick={() => textWorkspace?.jumpToLine(heading.line)}
                >{heading.text}</button>
              </li>
            {/each}
          </ul>
        </div>
      {/if}

      <p class="rail-note">Everything stays on this computer.</p>
    </aside>
  {:else}
    <div class="filerail-collapsed">
      <button type="button" class="rail-expand" title="Show File Info (⌘I)" aria-label="Show File Info" onclick={toggleInspector}>
        <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-info" /></svg>
      </button>
    </div>
  {/if}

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
        onSummary={(summary) => (textSummary = summary)}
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
    width:224px;flex:none;overflow:auto;padding:12px;
    background:var(--bg-surface);border-right:1px solid var(--border-subtle);
  }
  .filerail-collapsed{
    flex:none;width:34px;padding:8px 4px;display:flex;flex-direction:column;align-items:center;
    background:var(--bg-surface);border-right:1px solid var(--border-subtle);
  }
  .rail-expand,.rail-close{
    width:26px;height:26px;padding:0;border:0;border-radius:var(--radius-control);
    background:transparent;color:var(--text-secondary);cursor:pointer;
    display:inline-flex;align-items:center;justify-content:center;font-size:var(--text-sm);
  }
  .rail-expand:hover,.rail-close:hover{background:var(--bg-hover);color:var(--text-primary)}
  .rail-expand .ico{width:16px;height:16px}
  .rail-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
  .rail-title{margin:0;font-size:var(--text-xs);font-weight:500;color:var(--text-primary)}
  .rail-facts{margin:0;display:flex;flex-direction:column;gap:8px;font-size:var(--text-xs)}
  .rail-facts dt{color:var(--text-secondary);font-size:var(--text-2xs);margin-bottom:2px}
  .rail-facts dd{margin:0;color:var(--text-primary);overflow-wrap:anywhere}
  .rail-section{margin-top:14px;padding-top:12px;border-top:1px solid var(--border-subtle)}
  .rail-section-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;font-size:var(--text-2xs);color:var(--text-secondary)}
  .rail-action{border:0;background:transparent;color:var(--action-primary);font:500 var(--text-2xs) var(--font-ui);cursor:pointer;padding:2px 4px;border-radius:var(--radius-control)}
  .rail-action:hover{background:var(--bg-hover)}
  .rail-mono{margin:0;font-family:var(--font-mono);font-size:var(--text-2xs);line-height:1.45;color:var(--text-primary);word-break:break-all}
  .rail-btn{width:100%;justify-content:center}
  .rail-outline{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
  .rail-heading{
    width:100%;text-align:left;padding:3px 4px;border:0;border-radius:var(--radius-control);
    background:transparent;color:var(--text-secondary);font:400 var(--text-xs)/1.35 var(--font-ui);
    cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  }
  .rail-heading:hover{background:var(--bg-hover);color:var(--text-primary)}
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
