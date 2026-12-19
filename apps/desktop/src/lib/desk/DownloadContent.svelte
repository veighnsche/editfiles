<script lang="ts">
  import { onMount } from "svelte";
  import { RELEASE } from "../release";
  import { COPY } from "./copy";
  import { installPrompt, isStandalone, requestInstall } from "./pwa";
  import { showToast } from "./ui";

  export let onOpenFiles: (() => void) | null = null;

  let installNote = "";
  // Read after mount: this page is prerendered, and the server cannot know how it was opened.
  let standalone = false;
  /** Which row gets the one filled button: the Mac build on a Mac, the web app elsewhere. */
  let platform: "mac" | "other" | null = null;
  onMount(() => {
    standalone = isStandalone();
    platform = detectMac() ? "mac" : "other";
  });

  function detectMac(): boolean {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    const name = nav.userAgentData?.platform || nav.platform || nav.userAgent;
    // iPadOS reports a Mac; a touch screen gives it away.
    return /mac/i.test(name) && !/iphone|ipad|ipod/i.test(nav.userAgent) && nav.maxTouchPoints < 2;
  }

  $: macPrimary = platform === "mac";
  $: webPrimary = platform === "other";

  const release = RELEASE.page;
  const repo = RELEASE.repo;

  async function install() {
    const message = await requestInstall();
    installNote = message;
    showToast(message);
  }
</script>

<div class="dl-page">
  <header class="dl-head">
    <h1>{COPY.download.title}</h1>
    <p class="dl-lede">Both versions edit and convert files without an account or an upload. One opens in this browser; the other installs on your computer and works with real folders.</p>
  </header>

  <div class="dl-platforms">
    <div class="dl-platform">
      <div class="dl-platform-copy">
        <b>macOS</b>
        <span>Apple Silicon · macOS 14.4+ · {RELEASE.version.replace(/-unsigned$/, "")} · unsigned, not notarized</span>
      </div>
      <div class="dl-platform-actions">
        <a class={macPrimary ? "btn-primary" : "btn-outline"} href={RELEASE.dmg} target="_blank" rel="noopener noreferrer" data-event="download_mac_click" data-event-group="dmg" data-press="mac-dmg">Download DMG</a>
        <a class="btn-outline" href={RELEASE.zip} target="_blank" rel="noopener noreferrer" data-event="download_mac_click" data-event-group="zip" data-press="mac-zip">ZIP</a>
      </div>
    </div>

    <div class="dl-platform">
      <div class="dl-platform-copy"><b>Web app</b><span>{standalone ? "Installed on this device" : "Runs in this browser"}</span></div>
      <div class="dl-platform-actions">
        {#if onOpenFiles}
          <button type="button" class={webPrimary && !$installPrompt ? "btn-primary" : "btn-outline"} onclick={onOpenFiles}>Go to Files</button>
        {:else}
          <a class={webPrimary && !$installPrompt ? "btn-primary" : "btn-outline"} href="/desk">Open the Web App</a>
        {/if}
        {#if $installPrompt}
          <button type="button" class={webPrimary ? "btn-primary" : "btn-outline"} onclick={install}>Install App</button>
        {/if}
      </div>
    </div>

    <div class="dl-platform muted">
      <div class="dl-platform-copy"><b>Windows</b><span>Configured in CI, not interactively verified</span></div>
      <span class="dl-status">Not available yet</span>
    </div>

    <div class="dl-platform muted">
      <div class="dl-platform-copy"><b>Linux</b><span>No build yet</span></div>
      <span class="dl-status">Not supported</span>
    </div>
  </div>

  {#if installNote}<p class="dl-note" role="status">{installNote}</p>{/if}

  {#if !$installPrompt && !standalone}
    <p class="dl-note">To install the web app, use your browser’s Install app option, or Share → Add to Home Screen.</p>
  {/if}

  <p class="dl-note">The macOS build is unsigned. On first launch, right-click the app and choose Open, or use System Settings → Privacy &amp; Security → Open Anyway. Check the release page for SHA-256 sums before installing.</p>

  <div class="dl-compare">
    <section>
      <h2>{COPY.download.browserTitle}</h2>
      <ul>{#each COPY.download.browserLines as line}<li>{line}</li>{/each}</ul>
    </section>
    <section>
      <h2>{COPY.download.nativeTitle}</h2>
      <ul>{#each COPY.download.nativeLines as line}<li>{line}</li>{/each}</ul>
    </section>
  </div>

  <div class="dl-links">
    <a href={release} target="_blank" rel="noopener noreferrer" data-press="release-notes">Release notes</a>
    <a href={release} target="_blank" rel="noopener noreferrer" data-press="checksums">Checksums</a>
    <a href={repo} target="_blank" rel="noopener noreferrer" data-press="github-source">Source</a>
    <a href={`${repo}/blob/main/LICENSE`} target="_blank" rel="noopener noreferrer" data-press="gpl-license">GPL-3.0 license</a>
  </div>
</div>

<style>
  .dl-page {
    color: var(--text-primary);
    font-family: var(--font-ui);
  }
  .dl-head {
    margin-bottom: 24px;
  }
  h1 {
    margin: 0 0 8px;
    font-size: var(--text-2xl);
    font-weight: 500;
    letter-spacing: -0.4px;
    line-height: 1.15;
  }
  .dl-lede {
    max-width: 64ch;
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--text-sm);
    line-height: 1.55;
  }
  .dl-compare {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 24px;
    margin-top: 32px;
    padding-top: 24px;
    border-top: 1px solid var(--border-subtle);
  }
  .dl-compare h2 {
    margin: 0 0 8px;
    font-size: var(--text-base);
    font-weight: 500;
  }
  .dl-compare ul {
    margin: 0;
    padding-left: 16px;
    color: var(--text-secondary);
    font-size: var(--text-xs);
    line-height: 1.6;
  }
  .dl-compare li { margin-bottom: 4px; }
  .dl-note {
    max-width: 68ch;
    margin: 16px 0 0;
    color: var(--text-secondary);
    font-size: var(--text-xs);
    line-height: 1.6;
  }
  .dl-platform {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 12px 0;
  }
  .dl-platform + .dl-platform { border-top: 1px solid var(--border-subtle); }
  .dl-platform b {
    display: block;
    font-size: var(--text-sm);
    font-weight: 500;
  }
  .dl-platform-copy span {
    display: block;
    margin-top: 2px;
    color: var(--text-secondary);
    font-size: var(--text-xs);
  }
  .dl-platform.muted b { color: var(--text-secondary); }
  .dl-platform-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
  }
  .dl-platform-actions .btn-primary,
  .dl-platform-actions .btn-outline {
    height: var(--control-md);
    font-size: var(--text-sm);
    text-decoration: none;
  }
  .dl-status {
    color: var(--text-secondary);
    font-size: var(--text-xs);
    white-space: nowrap;
  }
  .dl-links {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    margin-top: 24px;
    font-size: var(--text-xs);
  }
  .dl-links a {
    color: var(--desk-link, var(--action-primary));
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  @media (max-width: 760px) {
    h1 { font-size: var(--text-xl); }
    .dl-compare { grid-template-columns: 1fr; gap: 16px; }
    .dl-platform { align-items: flex-start; flex-direction: column; gap: 8px; }
    .dl-platform-actions { justify-content: flex-start; }
  }
</style>
