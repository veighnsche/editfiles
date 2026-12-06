const CACHE = "editfiles-desk-v2";
const PRECACHE = [];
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
      await self.clients.claim();
    })(),
  );
});

function isCacheable(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith("/_app/")) return true;
  if (url.pathname.startsWith("/desk/")) return true;
  if (url.pathname.startsWith("/desk-assets/")) return true;
  if (url.pathname === "/desk" || url.pathname === "/desk/" || url.pathname === "/download") return true;
  if (url.pathname === "/manifest.webmanifest" || url.pathname === "/favicon.png") return true;
  return false;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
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

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(request);
      if (hit) return hit;
      try {
        const response = await fetch(request);
        if (response.ok && (response.type === "basic" || response.type === "default")) {
          void cache.put(request, response.clone());
        }
        return response;
      } catch {
        return Response.error();
      }
    })(),
  );
});
