<script lang="ts">
  // The native Settings window (⌘,): Appearance and the default folder for new files
  // (docs/REDESIGN.md 1.1). Values live in localStorage, which every EditFiles window
  // shares, so the other windows follow through the storage event.
  import { onMount } from "svelte";
  import { APPEARANCE } from "./vocabulary";
  import { DEFAULT_FOLDER_KEY } from "./platform/tauri/paths";

  type Appearance = "system" | "light" | "dark";

  let appearance: Appearance = "system";
  let folder = "";

  onMount(() => {
    const stored = localStorage.getItem("ef-theme");
    appearance = stored === "light" || stored === "dark" ? stored : "system";
    folder = localStorage.getItem(DEFAULT_FOLDER_KEY) ?? "";
    applyAppearance();
  });

  function applyAppearance() {
    const dark =
      appearance === "dark" ||
      (appearance === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }

  function setAppearance(next: Appearance) {
    appearance = next;
    if (next === "system") localStorage.removeItem("ef-theme");
    else localStorage.setItem("ef-theme", next);
    applyAppearance();
  }

  async function chooseFolder() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, multiple: false, defaultPath: folder || undefined });
      if (typeof picked !== "string") return;
      folder = picked;
      localStorage.setItem(DEFAULT_FOLDER_KEY, picked);
    } catch {
      // No picker in the browser preview.
    }
  }

  function resetFolder() {
    folder = "";
    localStorage.removeItem(DEFAULT_FOLDER_KEY);
  }
</script>

<div class="settings">
  <div class="settings-drag" data-tauri-drag-region></div>
  <h1>Settings</h1>

  <fieldset>
    <legend>{APPEARANCE.label}</legend>
    {#each [["system", APPEARANCE.system], ["light", APPEARANCE.light], ["dark", APPEARANCE.dark]] as [id, label]}
      <label class="choice">
        <input
          type="radio"
          name="appearance"
          value={id}
          checked={appearance === id}
          onchange={() => setAppearance(id as Appearance)}
        />
        {label}
      </label>
    {/each}
  </fieldset>

  <fieldset>
    <legend>Default folder for new files</legend>
    <p class="folder" title={folder}>{folder || "The folder the system suggests (usually Documents)"}</p>
    <div class="row">
      <button type="button" onclick={chooseFolder}>Choose…</button>
      {#if folder}<button type="button" onclick={resetFolder}>Use the system default</button>{/if}
    </div>
    <p class="hint">Save panels for new documents and templates open here first.</p>
  </fieldset>
</div>

<style>
  .settings {
    height: 100vh;
    overflow: auto;
    padding: 36px 28px 24px;
    background: var(--bg-surface);
    color: var(--text-primary);
  }
  .settings-drag {
    position: fixed;
    inset: 0 0 auto 0;
    height: 30px;
  }
  h1 {
    margin: 0 0 18px;
    font-size: var(--text-lg, 17px);
    font-weight: 600;
  }
  fieldset {
    margin: 0 0 20px;
    padding: 0;
    border: 0;
  }
  legend {
    margin: 0 0 8px;
    padding: 0;
    font-size: var(--text-sm, 13px);
    font-weight: 500;
  }
  .choice {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 0;
    font-size: var(--text-sm, 13px);
  }
  .folder {
    margin: 0 0 8px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-sm, 13px);
  }
  .row {
    display: flex;
    gap: 8px;
  }
  .row button {
    height: 28px;
    padding: 0 12px;
    border: 1px solid var(--control-border, var(--border-subtle));
    border-radius: var(--radius-control, 6px);
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-sm, 13px);
    cursor: pointer;
  }
  .hint {
    margin: 8px 0 0;
    font-size: var(--text-xs, 12px);
    color: var(--text-secondary);
  }
</style>
