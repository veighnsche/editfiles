<script lang="ts">
  import { onMount } from "svelte";
  import { APPEARANCE, PLACES, WORKSPACE_NAMES } from "./vocabulary";

  type Platform = "macos" | "windows" | "linux";
  type Mode = "start" | "pdf" | "media" | "generator" | "batch";
  type Section = "file" | "home" | "pdf" | "media" | "view" | "help" | "batch";

  export let mode: Mode = "start";
  export let active: Section = "home";
  export let fileName = "Invoice-March.pdf";
  export let fileKind = "pdf";
  export let fileIcon = "#i-file-pdf";
  export let workspaceLabel = "PDF";
  export let showHistory = true;
  export let showView = true;
  export let showTheme = true;
  export let canUndo = true;
  export let canRedo = true;
  export let saved = "Saved 12:03";
  /** The open document has edits that are not in its file yet. */
  export let edited = false;
  export let theme: "light" | "dark" = "light";
  export let onStart: () => void = () => {};
  export let onFile: () => void = () => {};
  export let onTab: (tab: "pdf" | "media" | "view" | "help") => void = () => {};
  export let onUndo: () => void = () => {};
  export let onRedo: () => void = () => {};
  export let onTheme: () => void = () => {};
  export let onSearch: () => void = () => {};
  export let onHelp: () => void = () => {};

  function detectPlatform(): Platform {
    if (typeof document === "undefined") return "macos";
    if (import.meta.env.DEV) {
      const preview = new URLSearchParams(location.search).get("shell");
      if (preview === "macos" || preview === "windows" || preview === "linux") {
        document.documentElement.dataset.os = preview;
        return preview;
      }
    }
    const os = document.documentElement.dataset.os;
    return os === "windows" || os === "linux" ? os : "macos";
  }

  let platform: Platform = detectPlatform();
  let maximized = false;
  let fullscreen = false;
  let focused = true;
  $: shortcut = platform === "macos" ? "⌘K" : "Ctrl K";

  onMount(() => {
    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    (async () => {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const os = await invoke<string>("os_name");
        if (!cancelled && (os === "macos" || os === "windows" || os === "linux")) {
          platform = os;
          document.documentElement.dataset.os = os;
        }

        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        const sync = async () => {
          if (cancelled) return;
          maximized = await win.isMaximized();
          fullscreen = await win.isFullscreen();
        };
        await sync();
        if (cancelled) return;
        unlisteners.push(await win.onResized(sync));
        unlisteners.push(
          await win.onFocusChanged(({ payload }) => {
            focused = payload;
          }),
        );
      } catch {
        // Browser preview, or the window API is not available.
      }
    })();

    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
    };
  });

  async function minimize() {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().minimize();
    } catch {
      // Browser preview.
    }
  }

  async function toggleMaximize() {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      await win.toggleMaximize();
      maximized = await win.isMaximized();
    } catch {
      // Browser preview.
    }
  }

  async function closeWindow() {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {
      // Browser preview.
    }
  }
</script>

<header
  class="shell os-{platform}"
  class:focused
  class:fullscreen
  data-tauri-drag-region="deep"
>
  {#if platform === "macos"}
    <div class="shell-traffic" aria-hidden="true"></div>
  {/if}

  <nav class="shell-nav" aria-label="Sections">
    <button
      class="tab"
      class:active={active === "file"}
      onclick={onFile}
      aria-current={active === "file" ? "page" : undefined}>File</button
    >

    {#if mode === "pdf" || mode === "media"}
      <button
        class="tab"
        class:active={active === mode}
        onclick={() => onTab(mode)}
        aria-current={active === mode ? "page" : undefined}>{workspaceLabel}</button
      >
      {#if mode === "pdf" && showView}
        <button
          class="tab optional"
          class:active={active === "view"}
          onclick={() => onTab("view")}
          aria-current={active === "view" ? "page" : undefined}>View</button
        >
      {/if}
      <button
        class="tab"
        class:active={active === "help"}
        onclick={onHelp}
        aria-current={active === "help" ? "page" : undefined}>Help</button
      >
    {:else if mode === "batch"}
      <span class="tab active static" aria-current="page">Batch</span>
      <button
        class="tab"
        class:active={active === "home"}
        onclick={onStart}
        aria-current={active === "home" ? "page" : undefined}>Home</button
      >
      <button
        class="tab"
        class:active={active === "help"}
        onclick={onHelp}
        aria-current={active === "help" ? "page" : undefined}>Help</button
      >
    {:else if mode === "generator"}
      <button
        class="tab"
        class:active={active === "home"}
        onclick={onStart}
        aria-current={active === "home" ? "page" : undefined}>{WORKSPACE_NAMES.generator}</button
      >
      <button
        class="tab"
        class:active={active === "help"}
        onclick={onHelp}
        aria-current={active === "help" ? "page" : undefined}>Help</button
      >
    {:else}
      <button
        class="tab optional"
        class:active={active === "home"}
        onclick={onStart}
        aria-current={active === "home" ? "page" : undefined}>Home</button
      >
      <button
        class="tab"
        class:active={active === "help"}
        onclick={onHelp}
        aria-current={active === "help" ? "page" : undefined}>Help</button
      >
    {/if}
  </nav>

  {#if mode === "pdf" || mode === "media"}
    <div class="shell-docname" title={fileName}>
      <svg class="ico {fileKind}" viewBox="0 0 24 24" aria-hidden="true">
        <use href={fileIcon} />
      </svg>
      <span>{fileName}</span>
      {#if edited}<span class="shell-edited">Edited</span>{/if}
    </div>
  {/if}

  <div class="shell-actions">
    {#if (mode === "pdf" || mode === "media") && showHistory}
      <button class="iconbtn" onclick={onUndo} disabled={!canUndo} title={`Undo (${platform === "macos" ? "⌘Z" : "Ctrl+Z"})`} aria-label="Undo">
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-undo" /></svg>
      </button>
      <button class="iconbtn" onclick={onRedo} disabled={!canRedo} title={`Redo (${platform === "macos" ? "⇧⌘Z" : "Ctrl+Shift+Z"})`} aria-label="Redo">
        <svg class="ico" viewBox="0 0 24 24"><use href="#i-redo" /></svg>
      </button>
      <span class="savestate">
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-check" /></svg>
        <span>{saved}</span>
      </span>
    {/if}

    {#if showTheme}
      <button
        class="iconbtn"
        onclick={onTheme}
        title={`${APPEARANCE.label}: ${theme === "dark" ? APPEARANCE.dark : APPEARANCE.light}`}
        aria-label={`${APPEARANCE.label}: ${theme === "dark" ? APPEARANCE.dark : APPEARANCE.light}`}
      >
        <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
          <use href={theme === "dark" ? "#i-sun" : "#i-moon"} />
        </svg>
      </button>
    {/if}
    <button class="iconbtn" onclick={onHelp} title="Help" aria-label="Help">
      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-help" /></svg>
    </button>
    <button class="searchbtn" onclick={onSearch} title={`${PLACES.search} (${shortcut})`} aria-label={PLACES.search}>
      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-search" /></svg>
      <span class="search-label">{PLACES.search}</span>
      <kbd>{shortcut}</kbd>
    </button>
  </div>

  {#if platform !== "macos"}
    <div class="wincontrols {platform === 'windows' ? 'win' : 'compact'}" role="group" aria-label="Window controls">
      <button type="button" onclick={minimize} title="Minimize" aria-label="Minimize">
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 5.5h7" /></svg>
      </button>
      <button
        type="button"
        onclick={toggleMaximize}
        title={maximized ? "Restore" : "Maximize"}
        aria-label={maximized ? "Restore window" : "Maximize window"}
      >
        <svg viewBox="0 0 10 10" aria-hidden="true">
          {#if maximized}
            <path d="M3.5 1.5h5v5M1.5 3.5h5v5h-5z" />
          {:else}
            <rect x="1.5" y="1.5" width="7" height="7" />
          {/if}
        </svg>
      </button>
      <button type="button" class="close" onclick={closeWindow} title="Close" aria-label="Close window">
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" /></svg>
      </button>
    </div>
  {/if}
</header>
