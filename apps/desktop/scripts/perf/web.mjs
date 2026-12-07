#!/usr/bin/env node
// Web perf run for the desk (docs/LARGE_FILES_PLAN.md section 6.2).
//
//   node scripts/perf/web.mjs [--base URL] [--fixtures DIR] [--scale N] [--journeys open,scroll,import]
//                             [--browsers chromium,webkit,firefox] [--report FILE] [--timeout SECONDS] [--headed]
//
// --base       Where the desk is served. Default http://127.0.0.1:1420 (pnpm dev). The page is <base>/desk.
// --fixtures   Folder made by scripts/large-fixtures.mjs. Default <tmpdir>/editfiles-large-fixtures.
// --scale      The scale the fixtures were built with. Only used to warn when the manifest says otherwise.
// --journeys   open    open one file of each kind and wait for its view
//              scroll  open it, then scroll it for a few seconds
//              import  add the desk-3gb list (or what exists) to the desktop in one go
// --browsers   Default: all three. A browser that is not installed is skipped and named in the report
//              (pnpm exec playwright install chromium webkit firefox).
// --report     Also write the markdown table to this file. The table is always printed.
//
// Chromium: PerformanceObserver('longtask'), CDP Performance.getMetrics JSHeapUsedSize every 250 ms,
// renderer RSS from ps every second. WebKit and Firefox: timings, requestAnimationFrame gaps and
// storage.estimate() deltas. Each run gets a fresh browser context, so storage starts empty.
//
// JSHeapUsedSize counts the page's main thread only. Worker heaps (WASM cores, OPFS writes) show up in RSS.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { chromium, firefox, webkit } from "playwright";

const execFileAsync = promisify(execFile);
const MB = 1024 * 1024;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const BUDGET = { longTaskMs: 200, heapMb: 300 };

const OPEN_TARGETS = [
  { name: "orders-300mb.csv", kind: "csv" },
  { name: "wide-2000cols.csv", kind: "csv" },
  { name: "server-1gb.log", kind: "text" },
  { name: "latin1-20mb.txt", kind: "text" },
  { name: "utf16-20mb.txt", kind: "text" },
  { name: "pages-1000.pdf", kind: "pdf" },
  { name: "pages-5000.pdf", kind: "pdf" },
  { name: "tall-page.pdf", kind: "pdf" },
];

const SKIPPED_ON_PURPOSE = [
  "Media, archive, image, XLSX and document previews are not exercised yet (Phase 1 covers import, CSV, text and PDF).",
  "Cancel during import is exercised by the Phase 1 acceptance run, not by this script.",
];

function parseArgs(argv) {
  const opts = {
    base: "http://127.0.0.1:1420",
    fixtures: path.join(os.tmpdir(), "editfiles-large-fixtures"),
    scale: null,
    journeys: ["open", "scroll", "import"],
    browsers: ["chromium", "webkit", "firefox"],
    report: null,
    timeout: 120,
    headed: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    const value = () => {
      if (inline !== undefined) return inline;
      const next = argv[++i];
      if (next === undefined) throw new Error(`${flag} needs a value`);
      return next;
    };
    if (flag === "--base") opts.base = value().replace(/\/+$/, "");
    else if (flag === "--fixtures") opts.fixtures = path.resolve(value());
    else if (flag === "--scale") opts.scale = Number(value());
    else if (flag === "--journeys") opts.journeys = value().split(",").map((s) => s.trim()).filter(Boolean);
    else if (flag === "--browsers") opts.browsers = value().split(",").map((s) => s.trim()).filter(Boolean);
    else if (flag === "--report") opts.report = path.resolve(value());
    else if (flag === "--timeout") opts.timeout = Number(value());
    else if (flag === "--headed") opts.headed = true;
    else if (flag === "-h" || flag === "--help") opts.help = true;
    else throw new Error(`Unknown option ${arg}`);
  }
  for (const j of opts.journeys) if (!["open", "scroll", "import"].includes(j)) throw new Error(`Unknown journey ${j}. Use open, scroll or import.`);
  for (const b of opts.browsers) if (!["chromium", "webkit", "firefox"].includes(b)) throw new Error(`Unknown browser ${b}. Use chromium, webkit or firefox.`);
  return opts;
}

const fmtMb = (bytes) => (bytes === null || bytes === undefined ? "n/a" : `${(bytes / MB).toFixed(bytes >= 100 * MB ? 0 : 1)} MB`);
const fmtSize = (bytes) => (bytes >= 1024 * MB ? `${(bytes / 1024 / MB).toFixed(2)} GB` : bytes < MB ? `${(bytes / 1024).toFixed(1)} KB` : fmtMb(bytes));
const fmtMs = (ms) => (ms === null || ms === undefined ? "n/a" : ms >= 10000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);

async function loadFixtures(dir) {
  const found = new Map();
  let manifest = null;
  if (!existsSync(dir)) return { found, manifest, missingDir: true };
  try {
    manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8"));
  } catch {
    manifest = null;
  }
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name === "manifest.json" || entry.name.endsWith(".partial")) continue;
    const file = path.join(dir, entry.name);
    found.set(entry.name, { name: entry.name, path: file, size: (await stat(file)).size });
  }
  return { found, manifest, missingDir: false };
}

async function deskImportList(dir, found) {
  const listPath = path.join(dir, "desk-3gb", "list.json");
  try {
    const list = JSON.parse(await readFile(listPath, "utf8"));
    const files = [];
    for (const item of list.files) {
      const resolved = path.resolve(path.dirname(listPath), item.path);
      if (existsSync(resolved)) files.push({ name: item.name, path: resolved, size: (await stat(resolved)).size });
    }
    return { files, source: "desk-3gb/list.json" };
  } catch {
    const files = [...found.values()].filter((f) => OPEN_TARGETS.some((t) => t.name === f.name));
    return { files, source: "the open/scroll fixtures (no desk-3gb/list.json)" };
  }
}

const PROBE_SCRIPT = () => {
  const probe = { frames: 0, gaps: [], long: [] };
  let last = performance.now();
  const tick = (now) => {
    probe.frames += 1;
    const gap = now - last;
    last = now;
    if (gap > 50) probe.gaps.push(Math.round(gap));
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) probe.long.push(Math.round(entry.duration));
    }).observe({ type: "longtask", buffered: false });
  } catch {
    // WebKit and Firefox have no long task entries.
  }
  window.__efProbe = probe;
  window.__efProbeReset = () => {
    probe.frames = 0;
    probe.gaps.length = 0;
    probe.long.length = 0;
    last = performance.now();
  };
};

class Sampler {
  constructor(page, context, browser) {
    this.page = page;
    this.context = context;
    this.browser = browser;
    this.peakHeap = null;
    this.peakRss = null;
    this.running = false;
  }

  async start() {
    this.running = true;
    try {
      this.cdp = await this.context.newCDPSession(this.page);
      await this.cdp.send("Performance.enable");
      this.heapLoop = this.sampleHeap();
    } catch {
      this.cdp = null;
    }
    try {
      this.browserCdp = await this.browser.newBrowserCDPSession();
      this.rssLoop = this.sampleRss();
    } catch {
      this.browserCdp = null;
    }
  }

  async sampleHeap() {
    while (this.running) {
      try {
        const { metrics } = await this.cdp.send("Performance.getMetrics");
        const used = metrics.find((m) => m.name === "JSHeapUsedSize")?.value;
        if (typeof used === "number") this.peakHeap = Math.max(this.peakHeap ?? 0, used);
      } catch {
        // the page may be closing
      }
      await sleep(250);
    }
  }

  async sampleRss() {
    while (this.running) {
      try {
        const info = await this.browserCdp.send("SystemInfo.getProcessInfo");
        const ids = info.processInfo.filter((p) => p.type === "renderer").map((p) => p.id);
        if (ids.length) {
          const { stdout } = await execFileAsync("ps", ["-o", "rss=", "-p", ids.join(",")]);
          const total = stdout.split("\n").reduce((sum, line) => sum + (Number(line.trim()) || 0), 0) * 1024;
          this.peakRss = Math.max(this.peakRss ?? 0, total);
        }
      } catch {
        // ps or CDP can fail while processes exit
      }
      await sleep(1000);
    }
  }

  async stop() {
    this.running = false;
    await Promise.allSettled([this.heapLoop, this.rssLoop]);
    try {
      await this.cdp?.detach();
      await this.browserCdp?.detach();
    } catch {
      // already gone
    }
  }
}

async function storageUsage(page) {
  try {
    return await page.evaluate(async () => (await navigator.storage.estimate()).usage ?? null);
  } catch {
    return null;
  }
}

async function readToast(page) {
  try {
    return await page.evaluate(() => document.querySelector(".desk-toast")?.textContent?.trim() || null);
  } catch {
    return null;
  }
}

const READY_SELECTOR = ".desk-window .sheet-scroll table tbody tr, .desk-window .vsheet .vrow, .desk-window textarea, .desk-window .cm-editor, .desk-window .large-view, .desk-window canvas, .desk-window [data-large-text]";

async function triggerFileChooser(page, browserName, importMode, timeoutMs) {
  const chooserPromise = page.waitForEvent("filechooser", { timeout: Math.min(timeoutMs, 15000) });
  let usedMenu = false;
  if (importMode === "desktop") {
    try {
      await page.mouse.click(700, 500, { button: "right" });
      await page.locator("button", { hasText: "Add Files to Desktop" }).first().click({ timeout: 3000 });
      usedMenu = true;
    } catch {
      usedMenu = false;
    }
  }
  if (!usedMenu) await page.keyboard.press("ControlOrMeta+KeyO");
  return { chooser: await chooserPromise, usedMenu };
}

async function waitForImport(page, deadline, isDone, started = Date.now()) {
  const marks = { firstWindowMs: null, toastMs: null, readyMs: null, toast: null };
  while (Date.now() < deadline) {
    const state = await page
      .evaluate((selector) => ({
        windows: document.querySelectorAll(".desk-window").length,
        ready: Boolean(document.querySelector(selector)),
        toast: document.querySelector(".desk-toast")?.textContent?.trim() || null,
      }), READY_SELECTOR)
      .catch(() => null);
    if (state) {
      if (state.windows > 0 && marks.firstWindowMs === null) marks.firstWindowMs = Date.now() - started;
      if (state.toast && marks.toastMs === null) {
        marks.toastMs = Date.now() - started;
        marks.toast = state.toast;
      }
      if (state.toast && state.toast !== marks.toast) marks.toast = state.toast;
      if (state.ready && marks.readyMs === null) marks.readyMs = Date.now() - started;
      if (isDone(state, marks)) break;
    }
    await sleep(100);
  }
  return marks;
}

async function scrollWindow(page, kind, seconds) {
  const box = await page.locator(".desk-window .desk-window-body").first().boundingBox();
  if (!box) return { scrolled: 0 };
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    await page.mouse.wheel(0, 900);
    if (kind === "pdf") await page.keyboard.press("PageDown");
    await sleep(40);
  }
  const scrolled = await page.evaluate(() => {
    let best = 0;
    for (const el of document.querySelectorAll(".desk-window *")) {
      if (el.scrollHeight > el.clientHeight + 1) best = Math.max(best, el.scrollTop);
    }
    return Math.round(best);
  });
  return { scrolled };
}

function summariseProbe(probe) {
  const long = probe?.long ?? [];
  const gaps = probe?.gaps ?? [];
  return {
    longCount: long.length,
    longSum: long.reduce((a, b) => a + b, 0),
    longMax: long.length ? Math.max(...long) : 0,
    gapMax: gaps.length ? Math.max(...gaps) : 0,
    gapCount: gaps.length,
  };
}

async function runOne({ browser, browserName, opts, journey, label, size, execute }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const row = { browser: browserName, journey, fixture: label, size, result: "", notes: [] };
  try {
    await page.addInitScript(PROBE_SCRIPT);
    await page.goto(`${opts.base}/desk`, { waitUntil: "load", timeout: 30000 });
    await page.waitForSelector(".desk-root", { timeout: 30000 });
    await page.waitForTimeout(500);

    const sampler = browserName === "chromium" ? new Sampler(page, context, browser) : null;
    await sampler?.start();
    const usageBefore = await storageUsage(page);
    await page.evaluate(() => window.__efProbeReset?.());
    const started = Date.now();
    let outcome;
    try {
      outcome = await execute(page, Date.now() + opts.timeout * 1000, browserName);
    } finally {
      row.totalMs = Date.now() - started;
    }
    const probe = await page.evaluate(() => window.__efProbe && { gaps: [...window.__efProbe.gaps], long: [...window.__efProbe.long], frames: window.__efProbe.frames }).catch(() => null);
    await page.waitForTimeout(300);
    const usageAfter = await storageUsage(page);
    await sampler?.stop();

    Object.assign(row, summariseProbe(probe), outcome.metrics ?? {});
    row.result = outcome.result;
    row.heapPeak = sampler?.peakHeap ?? null;
    row.rssPeak = sampler?.peakRss ?? null;
    row.storageDelta = usageBefore !== null && usageAfter !== null ? usageAfter - usageBefore : null;
    row.supportsLongTasks = browserName === "chromium";
  } catch (error) {
    row.result = `error: ${error instanceof Error ? error.message.split("\n")[0] : error}`;
  } finally {
    await context.close().catch(() => {});
  }
  return row;
}


/** Firefox's file chooser does not fire change under Playwright; drop the bytes instead. */
async function dropFiles(page, files, overWindow) {
  if (files.some((file) => file.size > 64 * MB)) {
    throw new Error("Firefox drag/drop is limited to 64 MB in this script");
  }
  const payload = await Promise.all(
    files.map(async (file) => ({
      name: path.basename(file.path),
      data: (await readFile(file.path)).toString("base64"),
    })),
  );
  await page.evaluate(({ payload, overWindow }) => {
    const bytes = (value) => Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0));
    const transfer = new DataTransfer();
    for (const file of payload) {
      transfer.items.add(new File([bytes(file.data)], file.name));
    }
    const target = overWindow ? (document.querySelector(".desk-window") ?? document.querySelector(".desk-root")) : document.querySelector(".desk-root");
    const rect = target.getBoundingClientRect();
    target.dispatchEvent(new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
      clientX: rect.left + Math.min(300, rect.width / 2),
      clientY: rect.top + Math.min(300, rect.height / 2),
    }));
  }, { payload, overWindow });
}

function openExecute(file, kind, { scroll }) {
  return async (page, deadline, browserName) => {
    const started = Date.now();
    if (browserName === "firefox") {
      await dropFiles(page, [file], true);
    } else {
      const { chooser } = await triggerFileChooser(page, "any", "open", deadline - Date.now());
      await chooser.setFiles(file.path);
    }
    const marks = await waitForImport(page, deadline, (state, m) => m.readyMs !== null || (m.toast !== null && state.windows === 0 && Date.now() - started > 1500 && !/opened\.$/.test(m.toast)), started);
    let result;
    if (marks.readyMs !== null) result = "ready";
    else if (marks.toast && (marks.firstWindowMs === null || /not supported|larger|limit|enough|could not/i.test(marks.toast))) result = `refused: ${marks.toast}`;
    else if (marks.firstWindowMs !== null) result = `window opened, view not ready${marks.toast ? ` (${marks.toast})` : ""}`;
    else result = "timeout, no window";
    const metrics = { firstMs: marks.firstWindowMs, readyMs: marks.readyMs };
    if (scroll && marks.readyMs !== null) {
      await page.evaluate(() => window.__efProbeReset?.());
      const { scrolled } = await scrollWindow(page, kind, 4);
      metrics.scrolled = scrolled;
      result = scrolled > 0 ? `ready, scrolled ${scrolled.toLocaleString("en-US")} px` : "ready, did not scroll";
    }
    return { result, metrics };
  };
}

function importExecute(files) {
  return async (page, deadline, browserName) => {
    const started = Date.now();
    let usedMenu = false;
    if (browserName === "firefox") {
      await dropFiles(page, files, false);
    } else {
      const chooserResult = await triggerFileChooser(page, "any", "desktop", deadline - Date.now());
      usedMenu = chooserResult.usedMenu;
      await chooserResult.chooser.setFiles(files.map((f) => f.path));
    }
    const marks = await waitForImport(page, deadline, (state, m) => m.toast !== null && /(added to the desktop|opened|could not be saved|Nothing was added|Cancelled|skipped|larger|enough)/i.test(m.toast), started);
    const result = marks.toast ? `${usedMenu ? "" : "(Open…) "}${marks.toast}` : "timeout, no confirmation";
    return { result, metrics: { firstMs: marks.firstWindowMs, readyMs: marks.toastMs } };
  };
}

function verdict(row) {
  const flags = [];
  if (row.result.startsWith("error") || row.result.startsWith("timeout")) return "FAIL";
  if (row.supportsLongTasks && row.longMax > BUDGET.longTaskMs) flags.push(`long task ${row.longMax} ms`);
  if (!row.supportsLongTasks && row.gapMax > BUDGET.longTaskMs) flags.push(`frame gap ${row.gapMax} ms`);
  if (row.journey !== "import" && row.heapPeak && row.heapPeak > BUDGET.heapMb * MB) flags.push(`heap ${fmtMb(row.heapPeak)}`);
  return flags.length ? `check: ${flags.join(", ")}` : "ok";
}

function table(rows) {
  const headers = ["Browser", "Journey", "Fixture", "Size", "First window", "Ready/done", "Long tasks (n / sum / max)", "Max frame gap", "Peak JS heap", "Peak renderer RSS", "Storage Δ", "Result", "Budget"];
  const body = rows.map((r) => [
    r.browser,
    r.journey,
    r.fixture,
    r.size ? fmtSize(r.size) : "",
    fmtMs(r.firstMs),
    fmtMs(r.readyMs),
    r.supportsLongTasks ? `${r.longCount} / ${fmtMs(r.longSum)} / ${fmtMs(r.longMax)}` : "n/a",
    r.gapCount !== undefined ? (r.gapMax ? `${r.gapMax} ms (${r.gapCount} over 50 ms)` : "none over 50 ms") : "n/a",
    fmtMb(r.heapPeak),
    fmtMb(r.rssPeak),
    r.storageDelta === null || r.storageDelta === undefined ? "n/a" : `${r.storageDelta >= 0 ? "+" : "-"}${fmtMb(Math.abs(r.storageDelta))}`,
    r.result.replaceAll("|", "\\|"),
    verdict(r),
  ]);
  const lines = [`| ${headers.join(" | ")} |`, `| ${headers.map(() => "---").join(" | ")} |`];
  for (const line of body) lines.push(`| ${line.join(" | ")} |`);
  return lines.join("\n");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    const text = await readFile(new URL(import.meta.url), "utf8");
    console.log(text.split("\n").slice(1, 22).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    return 0;
  }

  try {
    const response = await fetch(`${opts.base}/desk`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    console.error(`Cannot reach ${opts.base}/desk (${error instanceof Error ? error.message : error}). Start the app with "pnpm dev", or pass --base.`);
    return 1;
  }

  const { found, manifest, missingDir } = await loadFixtures(opts.fixtures);
  if (missingDir || !found.size) {
    console.error(`No fixtures in ${opts.fixtures}. Build them first: node scripts/large-fixtures.mjs${opts.scale ? ` --scale ${opts.scale}` : ""} --only csv,log,pdf,text,xlsx`);
    return 1;
  }

  const skipped = [...SKIPPED_ON_PURPOSE];
  const manifestScale = manifest?.files?.find((f) => f.params?.scale !== undefined)?.params.scale;
  if (opts.scale !== null && manifestScale !== undefined && manifestScale !== opts.scale) {
    skipped.push(`--scale ${opts.scale} does not match the fixtures (built at scale ${manifestScale}). Numbers describe the fixtures, not --scale.`);
  }

  const openTargets = [];
  for (const target of OPEN_TARGETS) {
    const file = found.get(target.name);
    if (file) openTargets.push({ ...target, file });
    else skipped.push(`open/scroll ${target.name}: fixture not found in ${opts.fixtures}`);
  }
  const importList = await deskImportList(opts.fixtures, found);
  if (opts.journeys.includes("import") && !importList.files.length) skipped.push("import: no files to import");

  const rows = [];
  const versions = [];
  const launchers = { chromium, webkit, firefox };
  for (const browserName of opts.browsers) {
    let browser;
    try {
      browser = await launchers[browserName].launch({ headless: !opts.headed });
    } catch (error) {
      const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
      skipped.push(`${browserName}: not run (${/Executable doesn't exist|install/i.test(reason) ? `not installed, run: pnpm exec playwright install ${browserName}` : reason})`);
      continue;
    }
    versions.push(`${browserName} ${browser.version()}`);
    console.error(`Running ${browserName} ${browser.version()}…`);
    try {
      if (opts.journeys.includes("open")) {
        for (const target of openTargets) {
          console.error(`  open ${target.name}`);
          rows.push(await runOne({ browser, browserName, opts, journey: "open", label: target.name, size: target.file.size, execute: openExecute(target.file, target.kind, { scroll: false }) }));
        }
      }
      if (opts.journeys.includes("scroll")) {
        for (const target of openTargets) {
          console.error(`  scroll ${target.name}`);
          rows.push(await runOne({ browser, browserName, opts, journey: "scroll", label: target.name, size: target.file.size, execute: openExecute(target.file, target.kind, { scroll: true }) }));
        }
      }
      if (opts.journeys.includes("import") && importList.files.length) {
        const total = importList.files.reduce((sum, f) => sum + f.size, 0);
        console.error(`  import ${importList.files.length} files, ${fmtSize(total)}`);
        rows.push(await runOne({ browser, browserName, opts, journey: "import", label: `${importList.files.length} files from ${importList.source}`, size: total, execute: importExecute(importList.files) }));
      }
    } finally {
      await browser.close().catch(() => {});
    }
  }

  const header = [
    `# EditFiles web perf, ${new Date().toISOString()}`,
    "",
    `- Page: ${opts.base}/desk`,
    `- Fixtures: ${opts.fixtures}${manifestScale !== undefined ? ` (scale ${manifestScale})` : ""}`,
    `- Browsers: ${versions.join(", ") || "none ran"}`,
    `- Journeys: ${opts.journeys.join(", ")}`,
    `- Budget: no long task over ${BUDGET.longTaskMs} ms, JS heap at most ${BUDGET.heapMb} MB for a view-only open. Long tasks and heap need Chromium; WebKit and Firefox report frame gaps and storage deltas.`,
    "",
  ].join("\n");
  const tail = ["", "Skipped:", ...(skipped.length ? skipped.map((s) => `- ${s}`) : ["- nothing"])].join("\n");
  const report = `${header}\n${rows.length ? table(rows) : "No journeys ran."}\n${tail}\n`;
  console.log(report);
  if (opts.report) {
    await writeFile(opts.report, report);
    console.error(`Report written to ${opts.report}`);
  }
  return rows.some((r) => verdict(r) === "FAIL") ? 2 : 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
