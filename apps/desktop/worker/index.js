const ENGINE_PATHS = new Set([
  "/desk-assets/media-core/ffmpeg-core.wasm",
  "/desk-assets/typst-core/typst_ts_web_compiler_bg.wasm",
]);

const CANONICAL_HOST = "editfiles.app";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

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

    if (!ENGINE_PATHS.has(url.pathname)) {
      return secure(noindexOffCanonical(url, await env.ASSETS.fetch(request)));
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }

    const key = url.pathname.slice(1);
    const object = request.method === "HEAD" ? await env.ENGINES.head(key) : await env.ENGINES.get(key);
    if (!object) return secure(new Response("Not found", { status: 404 }));

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("content-type", "application/wasm");
    headers.set("content-length", String(object.size));
    headers.set("etag", object.httpEtag);
    headers.set("cache-control", "public, max-age=86400");
    headers.set("x-content-type-options", "nosniff");
    headers.set("cross-origin-resource-policy", "same-origin");
    return secure(new Response(request.method === "HEAD" ? null : object.body, { headers }));
  },
};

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
