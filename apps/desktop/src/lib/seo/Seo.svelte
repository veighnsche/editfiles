<script lang="ts">
  import { SITE_NAME, SITE_URL } from "./site";

  type Props = {
    /** 40-60 characters, unique per page. */
    title: string;
    /** 140-160 characters. */
    description: string;
    /** Path of the canonical URL, such as "/download". */
    path: string;
    /** 1200x630 image under /static. */
    image: string;
    imageAlt: string;
    jsonLd?: object[];
  };

  let { title, description, path, image, imageAlt, jsonLd = [] }: Props = $props();

  const url = $derived(SITE_URL + path);
  const imageUrl = $derived(SITE_URL + image);
  // "<" is escaped so a value can never close the script element early.
  const scripts = $derived(
    jsonLd.map((data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</` + "script>"),
  );
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="description" content={description} />
  <link rel="canonical" href={url} />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content={SITE_NAME} />
  <meta property="og:locale" content="en_US" />
  <meta property="og:url" content={url} />
  <meta property="og:title" content={title} />
  <meta property="og:description" content={description} />
  <meta property="og:image" content={imageUrl} />
  <meta property="og:image:type" content="image/jpeg" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content={imageAlt} />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content={title} />
  <meta name="twitter:description" content={description} />
  <meta name="twitter:image" content={imageUrl} />
  <meta name="twitter:image:alt" content={imageAlt} />
  {#each scripts as script}{@html script}{/each}
</svelte:head>
