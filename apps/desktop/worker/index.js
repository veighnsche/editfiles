const ENGINE_PATHS = new Set([
  "/desk-assets/media-core/ffmpeg-core.wasm",
  "/desk-assets/typst-core/typst_ts_web_compiler_bg.wasm",
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!ENGINE_PATHS.has(url.pathname)) return env.ASSETS.fetch(request);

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
