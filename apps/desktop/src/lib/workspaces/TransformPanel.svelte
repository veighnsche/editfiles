<script lang="ts">
  // The Transform panel (docs/REDESIGN.md 9.1): a transform's settings, a before → after
  // preview of the first 20 rows or lines, and one button named after the job. Spreadsheet
  // and Text share it; each passes its preview as rows (a text line is a one-cell row).
  import type { JobProgress } from "./jobs";
  import type { CombinePreview, PickedTable, SortKey, TransformDef, TransformSettingValue, TransformSettings, TransformSummary } from "./transforms";
  import JobStatus from "./JobStatus.svelte";

  export let def: TransformDef;
  export let settings: TransformSettings;
  export let before: string[][] = [];
  export let after: string[][] | null = null;
  export let summary: TransformSummary | null = null;
  export let busy = false;
  export let error = "";
  /** Convert to…: the start of the file it writes, or null for XLSX and PDF. */
  export let previewText: string | null = null;
  /** The sheet's column names, for settings that pick columns. */
  export let columns: string[] = [];
  /** Combine: the picked files, in the order of the "files" setting. */
  export let files: PickedTable[] = [];
  /** Combine: the dry run's new files, notes and message. */
  export let combined: CombinePreview | null = null;
  /** Combine: open the file picker for the "files" setting `key`. */
  export let onPickFiles: (key: string, multiple: boolean) => void = () => {};
  /** Says what the preview and the job cover: "the whole sheet", "the selected lines". */
  export let scope = "";
  /** The file's extension, for choices that depend on its format (text Convert to…). */
  export let ext = "";
  /**
   * A whole-table transform on a large table: there is no before/after sample to show, and
   * the job runs on every row through the host's engine (docs/LARGE_FILES_PLAN.md 3.5).
   */
  export let wholeTable = false;
  /** When set, Run stays enabled but cannot start, and this sentence is its tooltip. */
  export let runDisabledReason = "";
  /** A running job: the shared label, bar and Cancel line (4.2). */
  export let job: JobProgress | null = null;
  export let jobActive = false;
  export let onCancel: (() => void) | undefined = undefined;
  export let onChange: (settings: TransformSettings) => void = () => {};
  export let onRun: () => void = () => {};
  export let onClose: () => void = () => {};

  const PREVIEW_ROWS = 20;
  const PREVIEW_COLUMNS = 4;

  $: title = def.label.replace(/…$/, "");
  // The preview starts at the column the settings point at, so a change there is in view.
  $: focus = typeof settings.column === "number" ? settings.column : Array.isArray(settings.keys) ? ((settings.keys as SortKey[])[0]?.column ?? 0) : Array.isArray(settings.columns) ? ((settings.columns as number[])[0] ?? 0) : 0;
  $: first = Math.max(0, Math.min(focus, columns.length - PREVIEW_COLUMNS));
  $: shownBefore = before.slice(0, PREVIEW_ROWS).map((row) => row.slice(first, first + PREVIEW_COLUMNS));
  $: shownAfter = (after ?? []).slice(0, PREVIEW_ROWS).map((row) => row.slice(first, first + PREVIEW_COLUMNS));
  $: converting = def.mode === "convert";
  $: combining = def.mode === "combine";
  $: otherColumns = (files[0]?.columns ?? []).map((name, index) => String(name).trim() || `Column ${index + 1}`);
  $: firstOutput = combined?.outputs[0];
  // Every column: Merge adds its columns at the end, so the result scrolls sideways.
  $: shownOutput = (firstOutput?.rows ?? []).slice(0, PREVIEW_ROWS + 1);
  const MAX_LISTED = 12;
  const count = (value: number) => value.toLocaleString("en-US");
  $: nothing = !converting && summary?.changed === 0;
  $: format = String(settings.format ?? "");
  // A whole-table job has no dry run to enable it with; that is not a reason to disable Run.
  $: ready = converting || wholeTable || !!summary;
  $: runBlocked = busy || !!error || nothing || !ready || !!runDisabledReason;

  function set(key: string, value: TransformSettingValue) {
    onChange({ ...settings, [key]: value });
  }

  const listOf = (value: TransformSettingValue | undefined): number[] => (Array.isArray(value) ? (value as number[]) : []);
  const keysOf = (value: TransformSettingValue | undefined): SortKey[] => (Array.isArray(value) ? (value as SortKey[]) : []);

  function toggleColumn(key: string, column: number, on: boolean) {
    const list = listOf(settings[key]).filter((item) => item !== column);
    set(key, on ? [...list, column].sort((a, b) => a - b) : list);
  }

  function setKey(key: string, index: number, change: Partial<SortKey>) {
    set(key, keysOf(settings[key]).map((item, at) => (at === index ? { ...item, ...change } : item)));
  }

  function addKey(key: string) {
    const keys = keysOf(settings[key]);
    const used = new Set(keys.map((item) => item.column));
    const column = columns.findIndex((_, index) => !used.has(index));
    set(key, [...keys, { column: Math.max(0, column), descending: false }]);
  }

  function removeKey(key: string, index: number) {
    set(key, keysOf(settings[key]).filter((_, at) => at !== index));
  }

  let textTimer: ReturnType<typeof setTimeout> | undefined;
  /** Typing in a text setting waits a moment before the preview runs again. */
  function setText(key: string, value: string) {
    clearTimeout(textTimer);
    textTimer = setTimeout(() => set(key, value), 250);
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside class="transform-panel ws-panel" aria-label={`${title} settings`} onkeydown={keydown}>
  <header>
    <h2>{title}</h2>
    <button type="button" class="close" aria-label="Close" onclick={onClose}>×</button>
  </header>

  {#if def.settings?.length}
    <div class="settings">
      {#each def.settings.filter((setting) => !setting.when || setting.when(settings)) as setting (setting.key)}
        {#if setting.type === "checkbox"}
          <label class="check">
            <input
              type="checkbox"
              checked={settings[setting.key] === true}
              onchange={(event) => set(setting.key, event.currentTarget.checked)}
            />
            {setting.label}
          </label>
        {:else if setting.type === "files"}
          <fieldset class="list">
            <legend>{setting.label}</legend>
            {#each files as file (file.id)}
              <div class="picked">
                <span title={file.name}>{file.name}</span>
                <button type="button" class="remove" aria-label={`Remove ${file.name}`} onclick={() => set(setting.key, files.filter((item) => item.id !== file.id).map((item) => item.id))}>×</button>
              </div>
            {/each}
            {#if setting.multiple || !files.length}
              <button type="button" class="btn-tool pick" onclick={() => onPickFiles(setting.key, !!setting.multiple)}>{files.length ? "Add Files…" : setting.multiple ? "Choose Files…" : "Choose a File…"}</button>
            {:else}
              <button type="button" class="btn-tool pick" onclick={() => onPickFiles(setting.key, false)}>Choose Another File…</button>
            {/if}
          </fieldset>
        {:else if setting.type === "other-column"}
          {#if otherColumns.length}
            <label class="field">
              <span>{setting.label}</span>
              <select value={String(settings[setting.key] ?? 0)} onchange={(event) => set(setting.key, Number(event.currentTarget.value))}>
                {#each otherColumns as name, index (index)}<option value={String(index)}>{name}</option>{/each}
              </select>
            </label>
          {/if}
        {:else if setting.type === "column"}
          <label class="field">
            <span>{setting.label}</span>
            <select value={String(settings[setting.key] ?? 0)} onchange={(event) => set(setting.key, Number(event.currentTarget.value))}>
              {#each columns as name, index (index)}<option value={String(index)}>{name}</option>{/each}
            </select>
          </label>
        {:else if setting.type === "columns"}
          <fieldset class="list">
            <legend>{setting.label}{#if setting.emptyLabel && !listOf(settings[setting.key]).length}: {setting.emptyLabel.toLowerCase()}{/if}</legend>
            <div class="column-list">
              {#each columns as name, index (index)}
                <label class="check">
                  <input
                    type="checkbox"
                    checked={listOf(settings[setting.key]).includes(index)}
                    onchange={(event) => toggleColumn(setting.key, index, event.currentTarget.checked)}
                  />
                  {name}
                </label>
              {/each}
            </div>
          </fieldset>
        {:else if setting.type === "sort-keys"}
          <fieldset class="list">
            <legend>{setting.label}</legend>
            {#each keysOf(settings[setting.key]) as key, index (index)}
              <div class="sort-key">
                <span class="then">{index === 0 ? "" : "then"}</span>
                <select aria-label={`Column ${index + 1}`} value={String(key.column)} onchange={(event) => setKey(setting.key, index, { column: Number(event.currentTarget.value) })}>
                  {#each columns as name, column (column)}<option value={String(column)}>{name}</option>{/each}
                </select>
                <select aria-label={`Order ${index + 1}`} value={key.descending ? "desc" : "asc"} onchange={(event) => setKey(setting.key, index, { descending: event.currentTarget.value === "desc" })}>
                  <option value="asc">A to Z</option>
                  <option value="desc">Z to A</option>
                </select>
                {#if index > 0}
                  <button type="button" class="remove" aria-label={`Remove sort column ${index + 1}`} onclick={() => removeKey(setting.key, index)}>×</button>
                {/if}
              </div>
            {/each}
            {#if keysOf(settings[setting.key]).length < Math.min(4, columns.length)}
              <button type="button" class="add" onclick={() => addKey(setting.key)}>+ Add a column</button>
            {/if}
          </fieldset>
        {:else if setting.type === "text"}
          <label class="field">
            <span>{setting.label}</span>
            <input
              type="text"
              value={String(settings[setting.key] ?? "")}
              placeholder={setting.placeholder}
              oninput={(event) => setText(setting.key, event.currentTarget.value)}
            />
          </label>
        {:else}
          <fieldset>
            <legend>{setting.label}</legend>
            {#each setting.optionsFor?.(ext) ?? setting.options ?? [] as option (option.value)}
              <label class="check">
                <input
                  type="radio"
                  name={`${def.id}-${setting.key}`}
                  value={option.value}
                  checked={settings[setting.key] === option.value}
                  onchange={() => set(setting.key, option.value)}
                />
                {option.label}
              </label>
            {/each}
          </fieldset>
        {/if}
      {/each}
    </div>
  {/if}

  {#if combining}
    <section class="preview" aria-label="Preview">
      {#if combined}
        {#if combined.notes.length}
          <ul class="notes" aria-label="Check before running">
            {#each combined.notes as note, index (index)}<li>{note}</li>{/each}
          </ul>
        {/if}
        {#if combined.outputs.length > 1}
          <ul class="outputs" aria-label="New files">
            {#each combined.outputs.slice(0, MAX_LISTED) as output, index (index)}
              <li><span title={output.name}>{output.name}</span><span class="count">{count(output.count)} {output.count === 1 ? "row" : "rows"}</span></li>
            {/each}
          </ul>
          {#if combined.outputs.length > MAX_LISTED}<p class="note">And {count(combined.outputs.length - MAX_LISTED)} more.</p>{/if}
        {:else if firstOutput}
          <p class="note">{firstOutput.name}, {count(firstOutput.count)} {firstOutput.count === 1 ? "row" : "rows"}</p>
          <div class="result-scroll">
            <table aria-label="Result" class="result">
              <tbody>
                {#each shownOutput as row, index (index)}
                  <tr>{#each row as cell, column (column)}<td title={cell}>{cell}</td>{/each}</tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {:else if !busy && !error}
        <p class="note">{def.id === "split-file" ? "" : def.id === "merge-file" ? "Choose the file whose columns to add." : "Choose the files whose rows to add. Columns are matched by name."}</p>
      {/if}
      <p class="note">{combined && combined.outputs.length > 1 ? "Writes these as new files" : "Writes a new file"}{scope ? ` from ${scope}` : ""}. The open file is not changed.</p>
    </section>
  {:else if converting}
    <section class="preview" aria-label="Preview">
      {#if previewText !== null}
        <pre class="sample">{previewText}</pre>
        <p class="note">The start of the file{scope ? `. Converts ${scope}.` : "."}</p>
      {:else if def.kind === "text" && format === "pdf"}
        <p class="note">The Markdown typeset on A4 pages, with headings, lists, tables, quotes and code.</p>
      {:else if format === "xlsx"}
        <p class="note">An XLSX workbook with this sheet. It keeps the values, the header row and column widths.</p>
      {:else if format === "pdf"}
        <p class="note">The table typeset on A4 pages, with the header row repeated on each page and landscape pages when the table is wide.</p>
      {/if}
      <p class="note">The open file is not changed.</p>
    </section>
  {:else if wholeTable}
    <section class="preview" aria-label="Preview">
      <p class="note">Runs on every row of the table. The first rows show when it finishes.</p>
    </section>
  {:else}
  <section class="preview" aria-label="Preview">
    <div class="preview-head">
      <span>Before</span>
      <span>After</span>
    </div>
    <div class="preview-body">
      <table aria-label="Before">
        <tbody>
          {#each shownBefore as row, index (index)}
            <tr>{#each row as cell, column (column)}<td title={cell}>{cell}</td>{/each}</tr>
          {/each}
        </tbody>
      </table>
      <table aria-label="After">
        <tbody>
          {#if after}
            {#each shownAfter as row, index (index)}
              <tr>{#each row as cell, column (column)}<td title={cell} class:changed={cell !== (shownBefore[index]?.[column] ?? null)}>{cell}</td>{/each}</tr>
            {/each}
          {/if}
        </tbody>
      </table>
    </div>
    <p class="note">First {PREVIEW_ROWS} {def.kind === "table" ? "rows" : "lines"}{first > 0 ? `, from ${columns[first] ?? "that column"}` : ""}{scope ? `. Runs on ${scope}.` : "."}</p>
  </section>
  {/if}

  {#if runDisabledReason}
    <p class="note reason">{runDisabledReason}</p>
  {/if}

  <footer>
    <p class="summary" aria-live="polite">
      {#if error}<span class="error">{error}</span>{:else if busy && (converting || combining || wholeTable) && !summary}Working…{:else if busy && !summary}Checking…{:else if summary && !converting}{summary.message}.{/if}
    </p>
    <button type="button" class="run" disabled={runBlocked} title={runDisabledReason || undefined} onclick={onRun}>{def.button(summary, settings)}</button>
    {#if jobActive || job}
      <JobStatus label={job?.label ?? "Working…"} done={job?.done ?? 0} total={job?.total} active={jobActive} onCancel={onCancel} />
    {/if}
  </footer>
</aside>

<style>
  /* Width, border, background and the drawer/sheet behaviour come from .ws-panel (layout.css, 2.3). */
  .transform-panel {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px;
    color: var(--text-primary);
    font-size: var(--text-xs);
  }
  header { display: flex; align-items: center; justify-content: space-between; }
  h2 { margin: 0; font-size: var(--text-sm); font-weight: 500; }
  .close {
    width: var(--control-sm);
    height: var(--control-sm);
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--text-base);
    cursor: pointer;
  }
  .close:hover { background: var(--bg-hover); }
  .settings { display: flex; flex-direction: column; gap: 8px; }
  /* Wrapped options sit a row apart, not 12px plus the 24px row (Filter Rows' Is: … Empty). */
  fieldset { margin: 0; padding: 0; border: 0; display: flex; gap: 0 12px; flex-wrap: wrap; }
  legend { padding: 0 0 4px; color: var(--text-secondary); }
  /* 24 px rows keep each checkbox and radio clear of the next (WCAG 2.5.8 spacing). */
  .check { display: inline-flex; align-items: center; gap: 6px; min-height: 24px; line-height: 1.35; }
  .field { display: flex; flex-direction: column; gap: 4px; }
  .field span { color: var(--text-secondary); }
  select,
  input[type="text"] {
    height: var(--control-sm);
    padding: 0 6px;
    /* The same field as the find bar and the rails: control border on the surface. */
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    min-width: 0;
  }
  fieldset.list { flex-direction: column; gap: 6px; flex-wrap: nowrap; }
  .column-list { display: flex; flex-direction: column; gap: 4px; max-height: 160px; overflow: auto; }
  .sort-key { display: grid; grid-template-columns: 30px 1fr 76px 22px; gap: 4px; align-items: center; }
  .then { color: var(--text-secondary); font-size: var(--text-2xs); }
  .sort-key .remove,
  .add {
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    cursor: pointer;
    padding: 2px 0;
    text-align: left;
  }
  .sort-key .remove { font-size: var(--text-base); text-align: center; }
  .sort-key .remove:hover,
  .add:hover { color: var(--text-primary); }
  .preview { display: flex; flex-direction: column; gap: 4px; flex: none; }
  .preview-head { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; color: var(--text-secondary); }
  .preview-body { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  table {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
    font-family: var(--font-mono);
    font-size: var(--text-2xs);
    border: 1px solid var(--border-subtle);
    background: var(--bg-canvas);
  }
  td {
    padding: 2px 4px;
    border-bottom: 1px solid var(--border-subtle);
    white-space: pre;
    overflow: hidden;
    text-overflow: ellipsis;
    height: 16px;
  }
  tr:last-child td { border-bottom: 0; }
  td.changed { background: color-mix(in srgb, var(--action-primary) 16%, transparent); }
  .note { margin: 0; color: var(--text-secondary); font-size: var(--text-2xs); }
  .result-scroll { overflow-x: auto; border: 1px solid var(--border-subtle); }
  table.result { width: max-content; min-width: 100%; table-layout: auto; border: 0; }
  table.result td { max-width: 120px; }
  .picked { display: grid; grid-template-columns: 1fr 22px; align-items: center; gap: 4px; }
  .picked span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .picked .remove { border: 0; background: transparent; color: var(--text-secondary); font-size: var(--text-base); cursor: pointer; }
  .picked .remove:hover { color: var(--text-primary); }
  .pick { align-self: flex-start; }
  .notes { margin: 0; padding: 6px 8px 6px 22px; border-radius: var(--radius-control); background: var(--status-warning-bg); font-size: var(--text-2xs); line-height: 1.4; }
  .outputs { margin: 0; padding: 0; list-style: none; border: 1px solid var(--border-subtle); background: var(--bg-canvas); max-height: 240px; overflow: auto; }
  .outputs li { display: grid; grid-template-columns: 1fr auto; gap: 8px; padding: 3px 6px; border-bottom: 1px solid var(--border-subtle); font-size: var(--text-2xs); }
  .outputs li span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .outputs li:last-child { border-bottom: 0; }
  .outputs .count { color: var(--text-secondary); font-variant-numeric: tabular-nums; }
  .sample {
    margin: 0;
    max-height: 240px;
    overflow: auto;
    padding: 6px 8px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-canvas);
    font-family: var(--font-mono);
    font-size: var(--text-2xs);
    line-height: 1.4;
    white-space: pre;
  }
  footer {
    position: sticky;
    bottom: -12px;
    margin: auto -12px -12px;
    padding: 10px 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-surface);
  }
  .summary { margin: 0; min-height: 16px; color: var(--text-secondary); }
  .reason { margin: 0; padding: 6px 8px; border-radius: var(--radius-control); background: var(--status-warning-bg); line-height: 1.4; }
  .error { color: var(--text-danger); }
  .run {
    height: var(--control-md);
    border: 0;
    border-radius: var(--radius-control);
    background: var(--action-primary);
    color: var(--text-on-action);
    font: inherit;
    font-weight: 500;
    cursor: pointer;
  }
  .run:disabled { opacity: 0.5; cursor: default; }
</style>
