// Engine delivery (docs/LARGE_FILES_PLAN.md Phase 4E).
//
// `scripts/stage-cloudflare.mjs` writes `engine-paths.json` with the exact build files it
// moved to R2. Those paths are content-hashed (`/desk-assets/engines/<hash>/<name>/…`) and
// are served with one-year immutable caching. Everything else stays on the asset handler.

import enginePaths from "./engine-paths.json" with { type: "json" };

const ENGINE_ROOT = "/desk-assets/engines/";
const R2_PATHS = new Set(enginePaths.paths ?? []);
const ALIASES = new Map(Object.entries(enginePaths.aliases ?? {}));
const CANONICAL_HOST = "editfiles.app";

// The blog at /blog is hosted by cmsfor.app (site "editfiles"); posts are written through
// its MCP server. Its pages already link to https://editfiles.app/blog/…
const BLOG_PATH = "/blog";
const BLOG_ORIGIN = "https://cmsfor.app/h/site_40a65433bf697199a45f";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === BLOG_PATH || url.pathname.startsWith(`${BLOG_PATH}/`)) {
      return blog(request, url);
    }

    // The web root opens the desk. Redirecting on the server (not in JavaScript) lets search
    // engines follow it. The short max-age keeps browsers from pinning it if "/" gets a page later.
    if (url.pathname === "/") {
      return secure(
        new Response(null, {
          status: 308,
          headers: { location: `/desk${url.search}`, "cache-control": "public, max-age=3600" },
        }),
      );
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      if (R2_PATHS.has(url.pathname) || ALIASES.has(url.pathname)) {
        return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
      }
      return secure(noindexOffCanonical(url, await env.ASSETS.fetch(request)));
    }

    // Old un-versioned URLs from a cached page: send them to the hashed path so both the
    // browser cache and the service worker key by the engine hash.
    const alias = ALIASES.get(url.pathname);
    if (alias) {
      return secure(
        new Response(null, {
          status: 308,
          headers: { location: `${alias}${url.search}`, "cache-control": "public, max-age=300" },
        }),
      );
    }

    if (!R2_PATHS.has(url.pathname)) {
      return secure(noindexOffCanonical(url, await env.ASSETS.fetch(request)));
    }

    const key = url.pathname.slice(1);
    const object = request.method === "HEAD" ? await env.ENGINES.head(key) : await env.ENGINES.get(key);
    if (!object) return secure(new Response("Not found", { status: 404 }));

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("content-type", contentType(url.pathname));
    headers.set("content-length", String(object.size));
    headers.set("etag", object.httpEtag);
    // Only content-hashed engine paths are safe to pin for a year.
    headers.set(
      "cache-control",
      url.pathname.startsWith(ENGINE_ROOT)
        ? "public, max-age=31536000, immutable"
        : "public, max-age=3600",
    );
    headers.set("x-content-type-options", "nosniff");
    headers.set("cross-origin-resource-policy", "same-origin");
    return secure(new Response(request.method === "HEAD" ? null : object.body, { headers }));
  },
};

/**
 * Proxies the hosted blog. Its responses skip `secure()`: the blog loads its fonts, images
 * and theme script from cmsfor.app, which cross-origin isolation (COEP require-corp) would
 * block, and the blog needs no SharedArrayBuffer. Redirects pass through unchanged.
 */
async function blog(request, url) {
  const rest = url.pathname.slice(BLOG_PATH.length);
  const upstream = new Request(`${BLOG_ORIGIN}${rest}${url.search}`, request);
  const response = await fetch(upstream, { redirect: "manual" });
  return noindexOffCanonical(url, response);
}

function contentType(pathname) {
  if (pathname.endsWith(".wasm")) return "application/wasm";
  if (pathname.endsWith(".js") || pathname.endsWith(".mjs")) return "text/javascript; charset=utf-8";
  return "application/octet-stream";
}

/**
 * Cross-origin isolation for the web app (docs/LARGE_FILES_PLAN.md 7, decision 5).
 * Applied here as well as in static/_headers, because responses returned by the Worker do
 * not all pass through the asset handler's header rules.
 */
function secure(response) {
  const copy = new Response(response.body, response);
  copy.headers.set("cross-origin-opener-policy", "same-origin");
  copy.headers.set("cross-origin-embedder-policy", "require-corp");
  if (!copy.headers.has("cross-origin-resource-policy")) {
    copy.headers.set("cross-origin-resource-policy", "same-origin");
  }
  return copy;
}

/** Preview and workers.dev hosts serve the same pages; keep them out of search results. */
function noindexOffCanonical(url, response) {
  if (url.hostname === CANONICAL_HOST) return response;
  const copy = new Response(response.body, response);
  copy.headers.set("x-robots-tag", "noindex");
  return copy;
}
