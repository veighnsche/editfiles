const CACHE = "editfiles-desk-v2";
const PRECACHE = [];
// Injected by scripts/precache-sw.mjs from the built engine manifest. The aliases keep an
// older cached page's un-versioned URL working while the cache key stays the hashed one.
const ENGINE_ALIASES = {};
const ENGINE_PREFIXES = [];
const CORE = [
  "/desk",
  "/desk/",
  "/download",
  "/manifest.webmanifest",
  "/desk-assets/pwa/icon-192.png",
  "/desk-assets/pwa/icon-512.png",
  "/desk-assets/pwa/apple-touch-icon.png",
  "/desk-assets/pwa/icon-maskable-512.png",
  "/desk-assets/wallpapers/01-still-lake-light.png",
  "/desk-assets/wallpapers/01-still-lake-dark.png",
  "/desk-assets/wallpapers/thumbs/01-still-lake-light.jpg",
  "/desk-assets/wallpapers/thumbs/01-still-lake-dark.jpg",
];

async function shellAssets() {
  try {
    const response = await fetch("/desk", { cache: "reload" });
    if (!response.ok) return [];
    const html = await response.text();
    const found = new Set(html.match(/\/_app\/[A-Za-z0-9_./-]+/g) ?? []);
    return [...found].map((path) => path.replace(/&amp;/g, "&"));
  } catch {
    return [];
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const urls = [...new Set([...CORE, ...PRECACHE])];
      await Promise.allSettled(urls.map((path) => cache.add(new Request(path, { cache: "reload" }))));
      const assets = await shellAssets();
      await Promise.allSettled(assets.map((path) => cache.add(path)));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key.startsWith("editfiles-desk-") && key !== CACHE).map((key) => caches.delete(key)));

      // Engine files live under a content hash. Drop entries for versions the build no
      // longer references; otherwise every dependency bump leaves 30-40 MB per engine behind.
      if (ENGINE_PREFIXES.length > 0) {
        const cache = await caches.open(CACHE);
        const requests = await cache.keys();
        await Promise.all(
          requests.map((request) => {
            const path = new URL(request.url).pathname;
            if (!path.startsWith("/desk-assets/engines/")) return undefined;
            if (ENGINE_PREFIXES.some((prefix) => path.startsWith(prefix))) return undefined;
            return cache.delete(request);
          }),
        );
      }

      await self.clients.claim();
    })(),
  );
});

function isCacheable(url) {
  if (url.origin !== self.location.origin) return false;
  // The engine manifest carries the current hashes and must never be served stale.
  if (url.pathname === "/desk-assets/engines/manifest.json") return false;
  if (url.pathname.startsWith("/_app/")) return true;
  if (url.pathname.startsWith("/desk/")) return true;
  if (url.pathname.startsWith("/desk-assets/")) return true;
  if (url.pathname === "/desk" || url.pathname === "/desk/" || url.pathname === "/download") return true;
  if (url.pathname === "/manifest.webmanifest" || url.pathname === "/favicon.png") return true;
  return false;
}

async function serve(request, canonicalUrl) {
  const cache = await caches.open(CACHE);
  // A canonical engine URL carries the hash, so an old and a new engine never share a key.
  const key = canonicalUrl ? canonicalUrl.href : request;
  const hit = await cache.match(key);
  if (hit) return hit;
  try {
    const response = await fetch(canonicalUrl ? new Request(canonicalUrl.href, request) : request);
    if (response.ok && (response.type === "basic" || response.type === "default")) {
      void cache.put(key, response.clone());
    }
    return response;
  } catch {
    return Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  let url = new URL(request.url);

  const alias = ENGINE_ALIASES[url.pathname];
  if (alias) {
    url = new URL(alias, url.origin);
    if (!isCacheable(url)) return;
    event.respondWith(serve(request, url));
    return;
  }

  if (!isCacheable(url)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(CACHE);
            void cache.put(request, response.clone());
          }
          return response;
        } catch {
          const cache = await caches.open(CACHE);
          return (
            (await cache.match(request)) ||
            (await cache.match("/desk")) ||
            (await cache.match("/download")) ||
            Response.error()
          );
        }
      })(),
    );
    return;
  }

  event.respondWith(serve(request, null));
});
