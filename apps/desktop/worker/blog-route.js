// Blog-only Worker on the route editfiles.app/blog* (wrangler.blog.jsonc). Routes run before
// the main Worker on the editfiles.app Custom Domain, which acts as their origin, so this
// puts the blog live without redeploying the app. Paths the route pattern catches that are
// not the blog (such as /blogger) go on to the main Worker unchanged.

import { blog, isBlogPath } from "./blog.js";
import { captureError } from "./alertfor.js";
import { trackServerError } from "./statsfor.js";

const CANONICAL_HOST = "editfiles.app";

function runBg(ctx, promise) {
  if (ctx?.waitUntil) ctx.waitUntil(promise);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const canonical = url.hostname === CANONICAL_HOST;
    try {
      if (!isBlogPath(url.pathname)) return await fetch(request);
      const response = await blog(request, url);
      if (response.status >= 500) {
        const err = new Error(`Blog upstream returned HTTP ${response.status}`);
        runBg(
          ctx,
          captureError(
            err,
            { route: `${request.method} ${url.pathname}`, context: { status: response.status, layer: "worker-blog" } },
            env,
          ),
        );
        if (canonical) runBg(ctx, trackServerError(url.pathname, err.message, env));
      }
      if (canonical) return response;
      const copy = new Response(response.body, response);
      copy.headers.set("x-robots-tag", "noindex");
      return copy;
    } catch (error) {
      runBg(
        ctx,
        captureError(
          error,
          { route: `${request.method} ${url.pathname}`, context: { layer: "worker-blog" } },
          env,
        ),
      );
      if (canonical) {
        const msg = error instanceof Error ? error.message : String(error);
        runBg(ctx, trackServerError(url.pathname, msg, env));
      }
      throw error;
    }
  },
};
