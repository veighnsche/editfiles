<script lang="ts">
  // The one find bar (docs/VISUAL_AUDIT.md 2.16), shared by Text and Spreadsheet. The host
  // owns the matching; the bar owns the fields, the count, the keys and the layout.
  // Enter / Shift+Enter (and ⌘G / ⇧⌘G) step through matches, Escape closes. One row at
  // wide widths; two rows when the window is narrow (2.3).
  import { tick } from "svelte";

  /** What is looked for. Bind it. */
  export let query = "";
  /** The 0-based match Find is on, or -1 before the first step. */
  export let current = -1;
  export let total = 0;
  /** A search is still running: show that rather than "No matches". */
  export let busy = false;
  /** A short state line that replaces the count, such as "Cancelled". */
  export let note = "";
  /** Shown in place of the count, such as "Not a valid pattern"; the detail goes in its title. */
  export let error = "";
  export let errorDetail = "";
  export let placeholder = "Find";
  /** Optional parts: Match case, a regular expression, and Replace. */
  export let caseOption = false;
  export let regexOption = false;
  export let replaceOption = false;
  export let matchCase = false;
  export let useRegex = false;
  export let replaceOpen = false;
  export let replacement = "";
  export let onStep: (delta: 1 | -1) => void = () => {};
  export let onClose: () => void = () => {};
  /** The query or an option changed: the host restarts from the first match. */
  export let onQueryChange: () => void = () => {};
  export let onReplace: () => void = () => {};
  export let onReplaceAll: () => void = () => {};

  let input: HTMLInputElement | undefined;
  let replaceInput: HTMLInputElement | undefined;

  /** Focus the query and select it, so typing replaces it. */
  export async function focus() {
    await tick();
    input?.focus();
    input?.select();
  }

  /** Put focus back on the query, as after Replace. */
  export function focusQuery() {
    input?.focus();
  }

  $: hasOptions = caseOption || regexOption || replaceOption;
  // Before the first step there is no current match, so show the total rather than "0 of N".
  $: countText = error ? "" : busy ? "Searching…" : note ? note
    : query
    ? !total ? "No matches"
    : current < 0 ? (total === 1 ? "1 match" : `${total.toLocaleString("en-US")} matches`)
    : `${current + 1} of ${total.toLocaleString("en-US")}`
    : "";

  function queryKeydown(event: KeyboardEvent) {
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === "Enter" || (mod && event.key.toLowerCase() === "g")) {
      event.preventDefault();
      onStep(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  function replaceKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      onReplace();
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  async function toggleReplace() {
    replaceOpen = !replaceOpen;
    if (replaceOpen) {
      await tick();
      replaceInput?.focus();
    }
  }
</script>

<div class="find-bar" role="search">
  <div class="find-main" class:has-options={hasOptions}>
    <input
      bind:this={input}
      bind:value={query}
      class="find-query"
      type="search"
      {placeholder}
      aria-label={placeholder}
      onkeydown={queryKeydown}
      oninput={onQueryChange}
    />
    <span class="find-count" aria-live="polite">
      {#if error}<span class="find-error" title={errorDetail || error}>{error}</span>{:else}{countText}{/if}
    </span>
    <span class="seg-group find-nav">
      <button type="button" aria-label="Previous match" title="Previous match (⇧↩)" disabled={!total} onclick={() => onStep(-1)}>
        <svg aria-hidden="true" class="ico up" viewBox="0 0 256 256"><use href="#i-chevron"></use></svg>
      </button>
      <button type="button" aria-label="Next match" title="Next match (↩)" disabled={!total} onclick={() => onStep(1)}>
        <svg aria-hidden="true" class="ico down" viewBox="0 0 256 256"><use href="#i-chevron"></use></svg>
      </button>
    </span>
    {#if hasOptions}
      <span class="find-options">
        {#if caseOption}
          <button
            type="button"
            class="chip-toggle"
            aria-pressed={matchCase}
            onclick={() => { matchCase = !matchCase; onQueryChange(); }}
          >Match case</button>
        {/if}
        {#if regexOption}
          <button
            type="button"
            class="chip-toggle"
            aria-pressed={useRegex}
            aria-label="Regular expression"
            title="Use a regular expression. Replace with $1, $2… for its groups."
            onclick={() => { useRegex = !useRegex; onQueryChange(); }}
          ><code>.*</code></button>
        {/if}
        {#if replaceOption}
          <button type="button" class="btn-tool" aria-expanded={replaceOpen} onclick={() => void toggleReplace()}>Replace…</button>
        {/if}
      </span>
    {/if}
    <button type="button" class="btn-tool find-done" title="Close Find (Esc)" onclick={onClose}>Done</button>
  </div>
  {#if replaceOption && replaceOpen}
    <div class="find-replace">
      <input
        bind:this={replaceInput}
        bind:value={replacement}
        class="find-query"
        type="text"
        placeholder="Replace with"
        aria-label="Replace with"
        onkeydown={replaceKeydown}
      />
      <button type="button" class="btn-tool" disabled={!total} onclick={onReplace}>Replace</button>
      <button type="button" class="btn-tool" disabled={!total} onclick={onReplaceAll}>Replace All</button>
    </div>
  {/if}
</div>

<style>
  .find-bar {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 8px;
    padding: 8px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-size: var(--text-xs);
  }
  .find-main {
    display: grid;
    grid-template-columns: minmax(120px, 240px) auto auto 1fr auto;
    grid-template-areas: "query count nav options done";
    align-items: center;
    gap: 8px;
  }
  .find-query { grid-area: query; }
  .find-count { grid-area: count; }
  .find-nav { grid-area: nav; }
  .find-options { grid-area: options; display: flex; align-items: center; gap: 8px; min-width: 0; }
  .find-done { grid-area: done; }
  .find-replace {
    display: grid;
    grid-template-columns: minmax(120px, 240px) auto auto;
    align-items: center;
    justify-content: start;
    gap: 8px;
  }
  input {
    width: 100%;
    min-width: 0;
    height: var(--control-sm);
    padding: 0 8px;
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-xs);
  }
  .find-count {
    min-width: 64px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .find-error { color: var(--text-danger); }
  .ico.up { transform: rotate(-90deg); }
  .ico.down { transform: rotate(90deg); }
  .find-nav > button { padding: 0; }
  .chip-toggle code { font-size: var(--text-2xs); }

  /* Narrow window: the query row, then the options row (docs/VISUAL_AUDIT.md 2.3). */
  @container workspace (max-width: 600px) {
    .find-main {
      grid-template-columns: minmax(0, 1fr) auto auto auto;
      grid-template-areas: "query count nav done";
    }
    .find-main.has-options { grid-template-areas: "query count nav done" "options options options options"; }
    .find-count { min-width: 0; }
    .find-replace { grid-template-columns: minmax(0, 1fr) auto auto; justify-content: stretch; }
  }
</style>
