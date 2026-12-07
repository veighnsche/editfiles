// Renders the Open Graph cards in static/og/ from scripts/og/card.html and real desk screenshots
// in scripts/og/shots/. Needs Google Chrome and ImageMagick (`magick`).
//   node scripts/make-og-images.mjs
// CHROME=/path/to/chrome overrides the browser.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const template = fileURLToPath(new URL("./og/card.html", import.meta.url));
const out = fileURLToPath(new URL("../static/og/", import.meta.url));

const cards = [
  {
    file: "editfiles-web-app",
    headline: "Edit files without uploading them",
    sub: "PDFs, images, spreadsheets, text, video and archives, right in your browser.",
    shot: "desk-pdf-invoice.jpg",
    chips: ["No account", "No upload", "Open source"],
  },
  {
    file: "editfiles-download",
    headline: "EditFiles for Mac and the web",
    sub: "Free and open source. Your files stay on your computer.",
    shot: "desk-files-window.jpg",
    crop: 150,
    chips: ["macOS 14.4+", "Web app", "GPL-3.0"],
  },
];

mkdirSync(out, { recursive: true });
for (const card of cards) {
  const url = pathToFileURL(template);
  url.search = new URLSearchParams({
    headline: card.headline,
    sub: card.sub,
    shot: card.shot,
    crop: String(card.crop ?? 0),
    chips: card.chips.join("|"),
  }).toString();
  const png = `${out}${card.file}.png`;
  execFileSync(chrome, [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--allow-file-access-from-files",
    "--force-device-scale-factor=1",
    "--window-size=1200,630",
    "--virtual-time-budget=3000",
    `--screenshot=${png}`,
    url.href,
  ], { stdio: "ignore" });
  execFileSync("magick", [png, "-strip", "-quality", "86", "-sampling-factor", "4:2:0", `${out}${card.file}.jpg`]);
  rmSync(png);
  console.log(`Wrote static/og/${card.file}.jpg`);
}
