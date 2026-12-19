<script lang="ts">
  // The native Settings window (⌘,): Appearance and the default folder for new files
  // (docs/REDESIGN.md 1.1). Values live in localStorage, which every EditFiles window
  // shares, so the other windows follow through the storage event.
  import { onMount } from "svelte";
  import { APPEARANCE } from "./vocabulary";
  import { DEFAULT_FOLDER_KEY } from "./platform/tauri/paths";
  import { TEXT_READ_ONLY_KEY } from "./workspaces/text/textFormat";

  type Appearance = "system" | "light" | "dark";

  let appearance: Appearance = "system";
  let folder = "";
  let textReadOnly = false;

  onMount(() => {
    const stored = localStorage.getItem("ef-theme");
    appearance = stored === "light" || stored === "dark" ? stored : "system";
    folder = localStorage.getItem(DEFAULT_FOLDER_KEY) ?? "";
    textReadOnly = localStorage.getItem(TEXT_READ_ONLY_KEY) === "1";
    applyAppearance();
  });

  function setTextReadOnly(next: boolean) {
    textReadOnly = next;
    if (next) localStorage.setItem(TEXT_READ_ONLY_KEY, "1");
    else localStorage.removeItem(TEXT_READ_ONLY_KEY);
  }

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

  <!-- 2.8: grouped sections, the same anatomy as the desk's Settings dialog. -->
  <fieldset class="settings-section">
    <legend class="settings-section-title">{APPEARANCE.label}</legend>
    <div class="settings-choices">
      {#each [["system", APPEARANCE.system], ["light", APPEARANCE.light], ["dark", APPEARANCE.dark]] as [id, label]}
        <label>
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
    </div>
  </fieldset>

  <section class="settings-section" aria-labelledby="settings-folder">
    <h2 class="settings-section-title" id="settings-folder">Default folder for new files</h2>
    <p class="folder" title={folder}>{folder || "The folder the system suggests (usually Documents)"}</p>
    <div class="settings-row">
      <button type="button" class="btn2" onclick={chooseFolder}>Choose…</button>
      {#if folder}<button type="button" class="btn2" onclick={resetFolder}>Use the system default</button>{/if}
    </div>
    <p class="settings-section-note">Save panels for new documents and templates open here first.</p>
  </section>

  <section class="settings-section" aria-labelledby="settings-reading">
    <h2 class="settings-section-title" id="settings-reading">Text files</h2>
    <label class="settings-check">
      <input
        type="checkbox"
        checked={textReadOnly}
        onchange={(event) => setTextReadOnly((event.currentTarget as HTMLInputElement).checked)}
      />
      Open text files read-only
    </label>
    <p class="settings-section-note">Prevents accidental edits when opening JSON, XML, Markdown or plain text to inspect and copy. Unlock any window with ⌘E.</p>
  </section>
</div>

<style>
  .settings {
    height: 100vh;
    overflow: auto;
    padding: 36px 24px 24px;
    background: var(--bg-surface);
    color: var(--text-primary);
  }
  .settings-drag {
    position: fixed;
    inset: 0 0 auto 0;
    height: 30px;
  }
  h1 {
    margin: 0 0 20px;
    font-size: var(--text-lg);
    font-weight: 500;
  }
  .folder {
    margin: 0 0 8px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-sm);
  }
  .settings-check {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: var(--text-sm);
    cursor: pointer;
  }
</style>
