// The blog at /blog is hosted by cmsfor.app (site "editfiles"); posts are written through its
// MCP server, and its pages already link to https://editfiles.app/blog/…
//
// Used by the main Worker (worker/index.js) and by the blog-only Worker (worker/blog-route.js,
// wrangler.blog.jsonc), which runs on the route editfiles.app/blog* in front of the main one.

export const BLOG_PATH = "/blog";
const BLOG_ORIGIN = "https://cmsfor.app/h/site_40a65433bf697199a45f";

export function isBlogPath(pathname) {
  return pathname === BLOG_PATH || pathname.startsWith(`${BLOG_PATH}/`);
}

/**
 * Proxies the hosted blog. Its responses skip the app's cross-origin isolation headers: the
 * blog loads its fonts, images and theme script from cmsfor.app, which COEP require-corp
 * would block, and the blog needs no SharedArrayBuffer. Redirects pass through unchanged.
 */
export async function blog(request, url) {
  const rest = url.pathname.slice(BLOG_PATH.length);
  return fetch(new Request(`${BLOG_ORIGIN}${rest}${url.search}`, request), { redirect: "manual" });
}
