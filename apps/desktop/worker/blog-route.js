// Blog-only Worker on the route editfiles.app/blog* (wrangler.blog.jsonc). Routes run before
// the main Worker on the editfiles.app Custom Domain, which acts as their origin, so this
// puts the blog live without redeploying the app. Paths the route pattern catches that are
// not the blog (such as /blogger) go on to the main Worker unchanged.

import { blog, isBlogPath } from "./blog.js";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (!isBlogPath(url.pathname)) return fetch(request);
    const response = await blog(request, url);
    if (url.hostname === "editfiles.app") return response;
    const copy = new Response(response.body, response);
    copy.headers.set("x-robots-tag", "noindex");
    return copy;
  },
};
