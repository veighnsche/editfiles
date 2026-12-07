# SEO checklist for editfiles.app

What search engines, AI assistants and link previews need from the site, and where each item stands.
Public pages: `/desk` (the web app) and `/download` (the comparison and download page). `/` redirects to `/desk`.

## Done (December 2026)

| # | Tier | What SEO wants | How it is met |
| --- | --- | --- | --- |
| 1 | Fatal | Real HTML for every public page. Most crawlers, AI bots and all link-preview bots don't run JavaScript; the whole site was client-rendered (`ssr = false`), so they saw an empty page titled "EditFiles". | `/download` is server-rendered and prerendered. `/desk` is prerendered with its head tags and a short intro; the desk itself loads after mount. See `src/routes/*/+page.ts`. |
| 2 | Fatal | Real 404s. Every unknown URL returned 200 with the app shell (soft 404s). | `wrangler.jsonc` uses `"not_found_handling": "404-page"` with `static/404.html` (noindex). |
| 3 | Fatal | A homepage redirect search engines can follow. `/` sent people to `/desk` with JavaScript only. | `worker/index.js` answers `/` with a 308 to `/desk` (query kept, 1 hour cache). |
| 4 | Revenue | One `<title>` per page, 40-60 characters, unique. The app shell's generic title came first, so browsers and bots used it. | Shell title removed from `src/app.html`. `/desk`: "Edit PDFs and Images Without Uploading \| EditFiles" (50). `/download`: "Download EditFiles: Free Local File Editor for Mac" (50). |
| 5 | Revenue | Meta descriptions, 140-160 characters. | 150 and 151 characters, in `src/routes/*/+page.svelte`. |
| 6 | Revenue | Absolute self-canonicals on the one canonical host. | `src/lib/seo/Seo.svelte`; origin in `src/lib/seo/site.ts`. Other hosts (workers.dev, previews) get `X-Robots-Tag: noindex` from the worker. |
| 7 | Revenue | Open Graph and Twitter card tags. | `og:type/site_name/locale/url/title/description/image (+type, width, height, alt)` and `twitter:card=summary_large_image` with title, description, image and alt. |
| 8 | Revenue | 1200x630 OG images from the real product, under 350 KB. | `static/og/editfiles-web-app.jpg` (69 KB) and `static/og/editfiles-download.jpg` (52 KB), built from real desk screenshots by `node apps/desktop/scripts/make-og-images.mjs`. |
| 9 | Revenue | H1 that matches the page topic. `/download` said "Choose how you want to work." | Now "Get EditFiles for your Mac, or use it in your browser." `/desk` has an H1 in its intro. |
| 10 | Revenue | Facts on the page match the product. `/download` linked 1.0.0 while 1.1.0 is the latest release. | Version and asset URLs come from `src/lib/release.ts`, used by the page and its structured data. |
| 11 | Revenue | robots.txt that allows crawling and names the sitemap. | `static/robots.txt`: allow all, AI assistants included. |
| 12 | Revenue | XML sitemap of the indexable pages. | `static/sitemap.xml`: `/desk`, `/download`. |
| 13 | Compounding | Structured data. | JSON-LD: `WebSite` and `WebApplication` on `/desk`, `SoftwareApplication` on `/download` (free offer, version, download URL, license, `sameAs` GitHub). No ratings: there are none to cite. |
| 14 | Compounding | A plain-text summary for AI assistants. | `static/llms.txt`, matching the pages. |
| 15 | Compounding | Internal links between the pages. | `/desk` intro links to `/download` and the source; `/download` links to `/desk`. |
| 16 | Fluff | Sample files kept out of the index (the sample invoice PDF was crawlable). | `X-Robots-Tag: noindex` on `/desk-assets/*` in `static/_headers`. |
| 17 | Fluff | Fresh HTML after deploys. | `Cache-Control: no-cache` for `/desk` and `/download`. |

## Needs you

| # | Tier | What | First action |
| --- | --- | --- | --- |
| 18 | Revenue | Verify the site in Google Search Console and Bing Webmaster Tools, submit `https://editfiles.app/sitemap.xml`, and request indexing of `/desk` and `/download`. | Add a Domain property in Search Console (DNS TXT record in Cloudflare), then import it into Bing Webmaster Tools. |
| 19 | Revenue | After deploy, check the live site. | `curl -sI https://editfiles.app/` shows 308 to `/desk`; `curl -s -o /dev/null -w '%{http_code}' https://editfiles.app/no-such-page` prints 404; paste `/desk` and `/download` into a link-preview checker to see the cards. |
| 20 | Compounding | Content pages for real queries ("edit PDF without uploading", "compress PDF offline", "convert HEIC on Mac" and similar). Two pages give search engines little to rank. | Pick 3-5 queries with keyword data, then one prerendered page per query that opens the matching workspace. |
| 21 | Compounding | Directory listings and comparison pages (open-source and privacy tool lists, "alternative to" pages). | Build a submission manifest from `llms.txt`; the OG images double as listing images. |
