<script lang="ts">
  import { COPY } from "./copy";
  import { installPrompt, isStandalone, promptInstall } from "./pwa";
  import { showToast } from "./ui";

  export let onOpenFiles: (() => void) | null = null;

  let installNote = "";

  const release = "https://github.com/veighnsche/editfiles/releases/tag/v1.0.0-unsigned";
  const asset = "https://github.com/veighnsche/editfiles/releases/download/v1.0.0-unsigned";
  const repo = "https://github.com/veighnsche/editfiles";

  async function install() {
    const result = await promptInstall();
    const message = result === "accepted"
      ? "Installing EditFiles."
      : result === "dismissed"
        ? "Install was cancelled. You can keep using the web app."
        : "Use your browser menu and choose “Install app” to add EditFiles.";
    installNote = message;
    showToast(message);
  }
</script>

<div class="dl-page">
  <header class="dl-head">
    <h1>{COPY.download.title}</h1>
    <p class="dl-lede">Both versions edit and convert files without an account or an upload. One opens in this browser; the other installs on your computer and works with real folders.</p>
  </header>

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

  <p class="dl-note">{COPY.download.both}</p>

  <div class="dl-platforms">
    <div class="dl-platform">
      <div class="dl-platform-copy">
        <b>macOS</b>
        <span>Apple Silicon · macOS 14.4+ · 1.0.0-unsigned · unsigned, not notarized</span>
      </div>
      <div class="dl-platform-actions">
        <a class="btn-primary" href={`${asset}/EditFiles-1.0.0-unsigned-aarch64.dmg`} target="_blank" rel="noopener noreferrer">Download DMG</a>
        <a class="btn-outline" href={`${asset}/EditFiles-1.0.0-unsigned-aarch64.zip`} target="_blank" rel="noopener noreferrer">ZIP</a>
      </div>
    </div>

    <div class="dl-platform muted">
      <div class="dl-platform-copy"><b>Windows</b><span>Configured in CI, not interactively verified</span></div>
      <span class="dl-status">Not available yet</span>
    </div>

    <div class="dl-platform muted">
      <div class="dl-platform-copy"><b>Linux</b><span>Not supported yet</span></div>
      <span class="dl-status">Not supported</span>
    </div>

    <div class="dl-platform">
      <div class="dl-platform-copy"><b>Web app</b><span>{isStandalone() ? "Installed on this device" : "Runs in this browser"}</span></div>
      <div class="dl-platform-actions">
        {#if onOpenFiles}
          <button type="button" class="btn-outline" onclick={onOpenFiles}>Open files</button>
        {:else}
          <a class="btn-outline" href="/desk">Open the web app</a>
        {/if}
        {#if $installPrompt}
          <button type="button" class="btn-primary" onclick={install}>Install app</button>
        {/if}
      </div>
    </div>
  </div>

  {#if installNote}<p class="dl-note" role="status">{installNote}</p>{/if}

  {#if !$installPrompt && !isStandalone()}
    <p class="dl-note">To install the web app, use your browser’s Install app option, or Share → Add to Home Screen.</p>
  {/if}

  <p class="dl-note">The macOS build is unsigned. On first launch, right-click the app and choose Open, or use System Settings → Privacy &amp; Security → Open Anyway. Check the release page for SHA-256 sums before installing.</p>

  <div class="dl-links">
    <a href={release} target="_blank" rel="noopener noreferrer">Release notes</a>
    <a href={release} target="_blank" rel="noopener noreferrer">Checksums</a>
    <a href={repo} target="_blank" rel="noopener noreferrer">Source</a>
    <a href={`${repo}/blob/main/LICENSE`} target="_blank" rel="noopener noreferrer">GPL-3.0 license</a>
  </div>
</div>

<style>
  .dl-page {
    color: var(--text-primary);
    font-family: var(--font-ui);
  }
  .dl-head {
    padding-bottom: 18px;
    border-bottom: 1px solid var(--border-subtle);
  }
  h1 {
    margin: 0 0 8px;
    font-size: 30px;
    font-weight: 500;
    letter-spacing: -0.4px;
    line-height: 1.15;
  }
  .dl-lede {
    max-width: 64ch;
    margin: 0;
    color: var(--text-secondary);
    font-size: 14px;
    line-height: 1.55;
  }
  .dl-compare {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 28px;
    padding: 18px 0;
    border-bottom: 1px solid var(--border-subtle);
  }
  .dl-compare h2 {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 500;
  }
  .dl-compare h2::before {
    content: "";
    display: block;
    width: 22px;
    height: 2px;
    margin-bottom: 8px;
    background: var(--action-primary);
  }
  .dl-compare ul {
    margin: 0;
    padding-left: 17px;
    color: var(--text-secondary);
    font-size: 13px;
    line-height: 1.6;
  }
  .dl-compare li { margin-bottom: 4px; }
  .dl-note {
    max-width: 68ch;
    margin: 16px 0 0;
    color: var(--text-secondary);
    font-size: 12px;
    line-height: 1.6;
  }
  .dl-platforms {
    margin-top: 16px;
    border-top: 1px solid var(--border-subtle);
  }
  .dl-platform {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    padding: 13px 0;
    border-bottom: 1px solid var(--border-subtle);
  }
  .dl-platform b {
    display: block;
    font-size: 14px;
    font-weight: 500;
  }
  .dl-platform-copy span {
    display: block;
    margin-top: 2px;
    color: var(--text-secondary);
    font-size: 12px;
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
    height: 30px;
    font-size: 12px;
    text-decoration: none;
  }
  .dl-status {
    color: var(--text-secondary);
    font-size: 12px;
    white-space: nowrap;
  }
  .dl-links {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    margin-top: 18px;
    font-size: 12px;
  }
  .dl-links a {
    color: var(--desk-link, var(--action-primary));
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  @media (max-width: 760px) {
    h1 { font-size: 26px; }
    .dl-compare { grid-template-columns: 1fr; gap: 14px; }
    .dl-platform { align-items: flex-start; flex-direction: column; gap: 8px; }
    .dl-platform-actions { justify-content: flex-start; }
  }
</style>
