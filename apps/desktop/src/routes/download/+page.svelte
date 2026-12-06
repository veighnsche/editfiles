<script lang="ts">
  import DownloadContent from "$lib/desk/DownloadContent.svelte";
  import { initPwa } from "$lib/desk/pwa";
  import { onMount } from "svelte";

  onMount(initPwa);
</script>

<svelte:head>
  <title>Download EditFiles</title>
  <meta name="description" content="Edit and convert PDFs, images, tables and text without uploading them. Use EditFiles in the browser or install the desktop app for real folders and the full engine set." />
  <meta name="theme-color" content="#f4f2ed" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="apple-touch-icon" href="/desk-assets/pwa/apple-touch-icon.png" />
</svelte:head>

<div class="public-page">
  <header class="public-head">
    <a class="wordmark" href="/desk" aria-label="EditFiles web app">
      <span class="mark" aria-hidden="true"></span>
      <span>EditFiles</span>
    </a>
    <nav>
      <a href="/desk">Web app</a>
      <a href="https://github.com/veighnsche/editfiles" target="_blank" rel="noreferrer">Source</a>
    </nav>
  </header>

  <main>
    <DownloadContent />
  </main>

  <footer class="public-foot">
    <span>EditFiles · GPL-3.0 · local by design</span>
    <span>No account. No upload. No telemetry.</span>
  </footer>
</div>

<style>
  .public-page {
    min-height: 100%;
    padding: 0 24px 40px;
    background:
      radial-gradient(900px 360px at 15% -8%, color-mix(in srgb, var(--action-primary) 9%, transparent), transparent 70%),
      var(--bg-canvas);
    color: var(--text-primary);
    font-family: var(--font-ui);
  }
  .public-head {
    max-width: 920px;
    margin: 0 auto;
    height: 68px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .wordmark {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    color: var(--text-primary);
    font-size: 15px;
    font-weight: 500;
    text-decoration: none;
    letter-spacing: -0.1px;
  }
  .mark {
    width: 18px;
    height: 22px;
    border: 1.5px solid currentColor;
    border-radius: 2px;
    position: relative;
  }
  .mark::after {
    content: "";
    position: absolute;
    left: 4px;
    top: 5px;
    width: 8px;
    border-top: 1.5px solid currentColor;
    box-shadow: 0 4px 0 currentColor, 0 8px 0 currentColor;
    opacity: 0.7;
  }
  .public-head nav {
    display: flex;
    gap: 18px;
    font-size: 12px;
  }
  .public-head nav a {
    color: var(--text-secondary);
    text-decoration: none;
  }
  .public-head nav a:hover { color: var(--text-primary); }
  main {
    max-width: 920px;
    margin: 0 auto;
    padding: 32px 0 8px;
  }
  .public-foot {
    max-width: 920px;
    margin: 36px auto 0;
    padding-top: 16px;
    border-top: 1px solid var(--border-subtle);
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 8px 20px;
    color: var(--text-secondary);
    font-size: 11px;
  }
  @media (max-width: 620px) {
    .public-page { padding: 0 16px 30px; }
    .public-head { height: 58px; }
    .public-head nav { gap: 12px; }
    main { padding-top: 22px; }
  }
</style>
