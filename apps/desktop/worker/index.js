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
      return new Response(null, {
        status: 308,
        headers: { location: `/desk${url.search}`, "cache-control": "public, max-age=3600" },
      });
    }

    if (!ENGINE_PATHS.has(url.pathname)) return noindexOffCanonical(url, await env.ASSETS.fetch(request));

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }

    const key = url.pathname.slice(1);
    const object = request.method === "HEAD" ? await env.ENGINES.head(key) : await env.ENGINES.get(key);
    if (!object) return new Response("Not found", { status: 404 });

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("content-type", "application/wasm");
    headers.set("content-length", String(object.size));
    headers.set("etag", object.httpEtag);
    headers.set("cache-control", "public, max-age=86400");
    headers.set("x-content-type-options", "nosniff");
    return new Response(request.method === "HEAD" ? null : object.body, { headers });
  },
};

/** Preview and workers.dev hosts serve the same pages; keep them out of search results. */
function noindexOffCanonical(url, response) {
  if (url.hostname === CANONICAL_HOST) return response;
  const copy = new Response(response.body, response);
  copy.headers.set("x-robots-tag", "noindex");
  return copy;
}
