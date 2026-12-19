<script lang="ts">
  import { onMount, type Component } from "svelte";
  import "$lib/desk/desk.css";
  import Seo from "$lib/seo/Seo.svelte";
  import { webAppJsonLd, websiteJsonLd } from "$lib/seo/site";
  import { reportError } from "$lib/desk/telemetry";

  // The desk uses browser-only APIs (OPFS, IndexedDB, workers), so it loads after mount.
  // Until then the prerendered intro below is the page: crawlers and link previews read it,
  // and people see it only if loading takes longer than a moment.
  let Desk = $state<Component | null>(null);
  onMount(async () => {
    try {
      Desk = (await import("$lib/desk/Desk.svelte")).default;
    } catch (error) {
      reportError(error, { subsystem: "boot", operation: "load_desk" });
      throw error;
    }
  });
</script>

<Seo
  title="Edit PDFs and Images Without Uploading | EditFiles"
  description="Edit and convert PDFs, images, spreadsheets, text, video and archives in your browser. Files stay on this device: no account, no upload."
  path="/desk"
  image="/og/editfiles-web-app.jpg"
  imageAlt="The EditFiles desk in a browser, with a PDF, a spreadsheet, notes and an image open as files on the desktop."
  jsonLd={[websiteJsonLd, webAppJsonLd]}
/>
<svelte:head>
  <meta name="theme-color" content="#f4f2ed" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="apple-touch-icon" href="/desk-assets/pwa/apple-touch-icon.png" />
</svelte:head>

{#if Desk}
  <Desk />
{:else}
  <main class="desk-intro">
    <h1>EditFiles</h1>
    <p>
      Edit and convert PDFs, images, spreadsheets, text, Office documents, archives, video and audio in your browser.
      Your files stay on this device: no account, no upload. This site collects cookieless usage stats and error reports.
    </p>
    <p class="desk-intro-status" role="status">Opening your desk…</p>
    <noscript><p>EditFiles needs JavaScript and WebAssembly to run in the browser.</p></noscript>
    <nav aria-label="EditFiles">
      <a href="/download">Get the Mac App</a>
      <a href="https://github.com/veighnsche/editfiles" data-press="github-source">Source code (GPL-3.0)</a>
    </nav>
  </main>
{/if}

<style>
  .desk-intro {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 24px;
    text-align: center;
    background: var(--bg-canvas);
    color: var(--text-primary);
    font-family: var(--font-ui);
    /* A fast load swaps in the desk before this shows, so it never flashes. */
    animation: desk-intro-in 0.2s ease-out 0.6s both;
  }
  h1 {
    margin: 0;
    font-size: 28px;
    font-weight: 500;
    letter-spacing: -0.3px;
  }
  p {
    max-width: 52ch;
    margin: 0;
    color: var(--text-secondary);
    font-size: 14px;
    line-height: 1.55;
  }
  .desk-intro-status {
    font-size: 12px;
  }
  nav {
    display: flex;
    gap: 18px;
    margin-top: 6px;
    font-size: 13px;
  }
  nav a {
    color: var(--action-primary);
  }
  @keyframes desk-intro-in {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .desk-intro { animation-duration: 0s; }
  }
</style>
