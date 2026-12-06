<script lang="ts">
  import Desk from "$lib/desk/Desk.svelte";
  import "$lib/desk/desk.css";
</script>

<svelte:head>
  <title>EditFiles</title>
  <meta name="description" content="Edit and convert PDFs, images, tables and text without uploading them. Your files stay on this computer." />
  <meta name="theme-color" content="#f4f2ed" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="apple-touch-icon" href="/desk-assets/pwa/apple-touch-icon.png" />
</svelte:head>

<Desk />
