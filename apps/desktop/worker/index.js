// Engine delivery (docs/LARGE_FILES_PLAN.md Phase 4E), blog proxy, statsfor.app server events,
// and alertfor.app error capture (server + same-origin browser relay).
//
// `scripts/stage-cloudflare.mjs` writes `engine-paths.json` with the exact build files it
// moved to R2. Those paths are content-hashed (`/desk-assets/engines/<hash>/<name>/…`) and
// are served with one-year immutable caching. Everything else stays on the asset handler.

import enginePaths from "./engine-paths.json" with { type: "json" };
import { blog, isBlogPath } from "./blog.js";
import { captureError, handleClientErrorRelay } from "./alertfor.js";
import { trackServerError, trackServerEvent } from "./statsfor.js";

const ENGINE_ROOT = "/desk-assets/engines/";
const CLIENT_ERROR_PATH = "/_ef/err";
const R2_PATHS = new Set(enginePaths.paths ?? []);
const ALIASES = new Map(Object.entries(enginePaths.aliases ?? {}));
const CANONICAL_HOST = "editfiles.app";

function runBg(ctx, promise) {
  if (ctx?.waitUntil) ctx.waitUntil(promise);
}

function engineGroup(pathname) {
  if (!pathname.startsWith(ENGINE_ROOT)) return "engine";
  const parts = pathname.slice(ENGINE_ROOT.length).split("/");
  // /desk-assets/engines/<hash>/<name>/<file>
  return parts[1] || parts[0] || "engine";
}

async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  const canonical = url.hostname === CANONICAL_HOST;

  if (url.pathname === CLIENT_ERROR_PATH) {
    return handleClientErrorRelay(request, url, env, ctx);
  }

  if (isBlogPath(url.pathname)) {
    const response = await blog(request, url);
    if (response.status >= 500) {
      const err = new Error(`Blog upstream returned HTTP ${response.status}`);
      runBg(ctx, captureError(err, { route: `${request.method} ${url.pathname}`, context: { status: response.status, layer: "blog-proxy" } }, env));
      if (canonical) runBg(ctx, trackServerError(url.pathname, err.message, env));
    }
    return noindexOffCanonical(url, response);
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
    const response = await env.ASSETS.fetch(request);
    if (response.status >= 500) {
      const err = new Error(`Assets handler returned HTTP ${response.status}`);
      runBg(ctx, captureError(err, { route: `${request.method} ${url.pathname}`, context: { status: response.status, layer: "assets" } }, env));
      if (canonical) runBg(ctx, trackServerError(url.pathname, err.message, env));
    }
    return secure(noindexOffCanonical(url, response));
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
    const response = await env.ASSETS.fetch(request);
    if (canonical && request.method === "GET" && url.pathname === "/llms.txt" && response.ok) {
      runBg(ctx, trackServerEvent("llm_doc_fetch", "llms-txt", env));
    }
    if (response.status >= 500) {
      const err = new Error(`Assets handler returned HTTP ${response.status}`);
      runBg(ctx, captureError(err, { route: `${request.method} ${url.pathname}`, context: { status: response.status, layer: "assets" } }, env));
      if (canonical) runBg(ctx, trackServerError(url.pathname, err.message, env));
    }
    return secure(noindexOffCanonical(url, response));
  }

  const key = url.pathname.slice(1);
  const object = request.method === "HEAD" ? await env.ENGINES.head(key) : await env.ENGINES.get(key);
  if (!object) {
    const err = new Error(`Missing staged R2 engine asset: ${key}`);
    runBg(ctx, captureError(err, { route: `${request.method} ${url.pathname}`, context: { r2Key: key, layer: "r2-engines" } }, env));
    if (canonical) runBg(ctx, trackServerError(url.pathname, err.message, env));
    return secure(new Response("Not found", { status: 404 }));
  }

  if (canonical && request.method === "GET") {
    runBg(ctx, trackServerEvent("engine_fetch", engineGroup(url.pathname), env));
  }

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
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handleRequest(request, env, ctx);
    } catch (error) {
      let route = request.method;
      let pathname = "/";
      let canonical = false;
      try {
        const url = new URL(request.url);
        pathname = url.pathname;
        route = `${request.method} ${pathname}`;
        canonical = url.hostname === CANONICAL_HOST;
      } catch {
        // Ignore malformed URL.
      }
      runBg(ctx, captureError(error, { route, context: { layer: "worker-main" } }, env));
      if (canonical) {
        const msg = error instanceof Error ? error.message : String(error);
        runBg(ctx, trackServerError(pathname, msg, env));
      }
      throw error;
    }
  },
};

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
