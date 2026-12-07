<script lang="ts">
  // The Transform panel (docs/REDESIGN.md 9.1): a transform's settings, a before → after
  // preview of the first 20 rows or lines, and one button named after the job. Spreadsheet
  // and Text share it; each passes its preview as rows (a text line is a one-cell row).
  import type { TransformDef, TransformSettings, TransformSummary } from "./transforms";

  export let def: TransformDef;
  export let settings: TransformSettings;
  export let before: string[][] = [];
  export let after: string[][] | null = null;
  export let summary: TransformSummary | null = null;
  export let busy = false;
  export let error = "";
  /** Says what the preview and the job cover: "the whole sheet", "the selected lines". */
  export let scope = "";
  export let onChange: (settings: TransformSettings) => void = () => {};
  export let onRun: () => void = () => {};
  export let onClose: () => void = () => {};

  const PREVIEW_ROWS = 20;
  const PREVIEW_COLUMNS = 4;

  $: title = def.label.replace(/…$/, "");
  $: shownBefore = before.slice(0, PREVIEW_ROWS).map((row) => row.slice(0, PREVIEW_COLUMNS));
  $: shownAfter = (after ?? []).slice(0, PREVIEW_ROWS).map((row) => row.slice(0, PREVIEW_COLUMNS));
  $: nothing = summary?.changed === 0;

  function set(key: string, value: boolean | string) {
    onChange({ ...settings, [key]: value });
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside class="transform-panel" aria-label={`${title} settings`} onkeydown={keydown}>
  <header>
    <h2>{title}</h2>
    <button type="button" class="close" aria-label="Close" onclick={onClose}>×</button>
  </header>

  {#if def.settings?.length}
    <div class="settings">
      {#each def.settings as setting (setting.key)}
        {#if setting.type === "checkbox"}
          <label class="check">
            <input
              type="checkbox"
              checked={settings[setting.key] === true}
              onchange={(event) => set(setting.key, event.currentTarget.checked)}
            />
            {setting.label}
          </label>
        {:else}
          <fieldset>
            <legend>{setting.label}</legend>
            {#each setting.options ?? [] as option (option.value)}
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
    <p class="note">First {PREVIEW_ROWS} {def.kind === "table" ? "rows" : "lines"}{scope ? `. Runs on ${scope}.` : "."}</p>
  </section>

  <footer>
    <p class="summary" aria-live="polite">
      {#if error}<span class="error">{error}</span>{:else if busy && !summary}Checking…{:else if summary}{summary.message}.{/if}
    </p>
    <button type="button" class="run" disabled={busy || !!error || nothing || !summary} onclick={onRun}>{def.button(summary)}</button>
  </footer>
</aside>

<style>
  .transform-panel {
    width: 300px;
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px 14px;
    border-left: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-primary);
    font-size: 12px;
    min-height: 0;
    overflow: auto;
  }
  header { display: flex; align-items: center; justify-content: space-between; }
  h2 { margin: 0; font-size: 13px; font-weight: 600; }
  .close {
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-secondary);
    font-size: 16px;
    cursor: pointer;
  }
  .close:hover { background: var(--bg-hover); }
  .settings { display: flex; flex-direction: column; gap: 8px; }
  fieldset { margin: 0; padding: 0; border: 0; display: flex; gap: 12px; flex-wrap: wrap; }
  legend { padding: 0 0 4px; color: var(--text-secondary); }
  .check { display: inline-flex; align-items: flex-start; gap: 6px; line-height: 1.35; }
  .preview { display: flex; flex-direction: column; gap: 4px; min-height: 0; }
  .preview-head { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; color: var(--text-secondary); }
  .preview-body { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  table {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
    font-family: var(--font-mono);
    font-size: 11px;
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
  td.changed { background: color-mix(in srgb, var(--action-primary) 16%, transparent); }
  .note { margin: 0; color: var(--text-secondary); font-size: 11px; }
  footer { margin-top: auto; display: flex; flex-direction: column; gap: 8px; }
  .summary { margin: 0; min-height: 16px; color: var(--text-secondary); }
  .error { color: var(--color-red-600); }
  .run {
    height: 30px;
    border: 0;
    border-radius: 6px;
    background: var(--action-primary);
    color: var(--text-on-action);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  .run:disabled { opacity: 0.5; cursor: default; }
</style>
