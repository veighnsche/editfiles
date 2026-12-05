import fs from "node:fs";
import path from "node:path";

const VERSION = "2.1.1";
const WEIGHT = process.env.PHOSPHOR_WEIGHT || "regular";
const BASE = `https://cdn.jsdelivr.net/npm/@phosphor-icons/core@${VERSION}/assets/${WEIGHT}`;
const SUFFIX = WEIGHT === "regular" ? "" : `-${WEIGHT}`;
const ROOT = path.resolve(import.meta.dirname);

// App icon id -> Phosphor bold icon name
const MAP = {
  // interface
  "i-file": "file",
  "i-folder": "folder",
  "i-open": "folder-open",
  "i-recent": "clock-counter-clockwise",
  "i-sample": "flask",
  "i-combine": "stack-plus",
  "i-split": "scissors",
  "i-compress": "arrows-in",
  "i-rotate": "arrow-clockwise",
  "i-sign": "signature",
  "i-convert": "arrows-left-right",
  "i-undo": "arrow-u-up-left",
  "i-redo": "arrow-u-up-right",
  "i-search": "magnifying-glass",
  "i-help": "question",
  "i-install": "download-simple",
  "i-close": "x",
  "i-back": "arrow-left",
  "i-print": "printer",
  "i-info": "info",
  "i-save": "floppy-disk",
  "i-image": "image",
  "i-resize": "corners-out",
  "i-crop": "crop",
  "i-tag": "tag",
  "i-zoom": "magnifying-glass-plus",
  "i-fit": "frame-corners",
  "i-window": "browser",
  "i-check": "check",
  "i-chevron": "caret-right",
  "i-share": "share-network",
  "i-shield": "shield-check",
  "i-warning": "warning",
  "i-funnel": "funnel",
  "i-arrow-right": "arrow-right",
  "i-moon": "moon",
  "i-sun": "sun",
  "i-export": "export",
  "i-play": "play",
  "i-pause": "pause",
  "i-waveform": "waveform",
  "i-list": "list",
  "i-table": "table",
  "i-hash": "hash",
  "i-plus": "plus",
  "i-trash": "trash",
  "i-sliders": "sliders",
  "i-chart": "chart-bar",
  "i-wand": "magic-wand",
  "i-eye": "eye",

  // file families
  "i-file-pdf": "file-pdf",
  "i-file-doc": "file-doc",
  "i-file-xls": "file-xls",
  "i-file-csv": "file-csv",
  "i-file-ppt": "file-ppt",
  "i-file-zip": "file-zip",
  "i-file-archive": "file-archive",
  "i-file-image": "file-image",
  "i-file-svg": "file-svg",
  "i-file-jpg": "file-jpg",
  "i-file-png": "file-png",
  "i-file-audio": "file-audio",
  "i-file-video": "file-video",
  "i-file-text": "file-text",
  "i-file-code": "file-code",
  "i-file-html": "file-html",
  "i-file-css": "file-css",
  "i-file-js": "file-js",
  "i-file-ts": "file-ts",
  "i-file-py": "file-py",
  "i-file-rs": "file-rs",
  "i-file-sql": "file-sql",
  "i-file-font": "text-t",
  "i-database": "database",
  "i-book": "book"
};

async function symbolFor(id, name) {
  const res = await fetch(`${BASE}/${name}${SUFFIX}.svg`);
  if (!res.ok) throw new Error(`Missing ${name}: ${res.status}`);
  const svg = await res.text();
  const inner = svg.match(/<svg[^>]*>([\s\S]*?)<\/svg>/i)?.[1];
  if (!inner) throw new Error(`Could not parse ${name}`);
  return `<symbol id="${id}" viewBox="0 0 256 256" fill="currentColor">${inner}</symbol>`;
}

const symbols = [];
for (const [id, name] of Object.entries(MAP)) {
  symbols.push(await symbolFor(id, name));
}

const sprite = `<svg class="sprite" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
${symbols.join("\n")}
</svg>`;

const appPath = path.join(ROOT, "editfiles.html");
let app = fs.readFileSync(appPath, "utf8");
if (!/<svg class="sprite"[\s\S]*?<\/svg>/.test(app)) {
  throw new Error("Sprite block not found in editfiles.html");
}
app = app.replace(/<svg class="sprite"[\s\S]*?<\/svg>/, sprite);
fs.writeFileSync(appPath, app);

const templates = [
  ["file-types.template.html", "file-types.html"],
  ["workspaces.template.html", "workspaces.html"]
];

for (const [input, output] of templates){
  const templatePath = path.join(ROOT, input);
  if (!fs.existsSync(templatePath)) continue;
  const outPath = path.join(ROOT, output);
  fs.writeFileSync(outPath, fs.readFileSync(templatePath, "utf8").replace("<!--SPRITE-->", sprite));
  console.log(`wrote ${output}`);
}

console.log(`wrote ${symbols.length} Phosphor ${WEIGHT} symbols into editfiles.html`);
