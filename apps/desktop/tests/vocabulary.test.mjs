import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  ACTIONS,
  PLACES,
  RETIRED,
  WORKSPACE_NAMES,
  retiredPhrasesIn,
  undoLabel,
  workspaceName,
} from "../src/lib/vocabulary.ts";

// Files whose UI copy has moved to the shared vocabulary. Each redesign phase adds the
// files it sweeps; the test keeps retired words from creeping back in.
const MIGRATED = [
  "src/lib/ShellBar.svelte",
  "src/lib/desk/ui.ts",
  "src/lib/workspaces/capabilities.ts",
  "src/lib/platform/tauri/paths.ts",
  "src/lib/FileWorkspace.svelte",
  "src/lib/desk/DeskWindow.svelte",
  "src/lib/desk/commands.ts",
  "src/lib/workspaces/text/TextWorkspace.svelte",
  "src/lib/workspaces/table/TableWorkspace.svelte",
  "src/lib/workspaces/image/ImageWorkspace.svelte",
  "src/lib/workspaces/font/FontWorkspace.svelte",
  "src/lib/workspaces/document/DocumentWorkspace.svelte",
  "src/lib/workspaces/archive/ArchiveWorkspace.svelte",
  "src/lib/workspaces/media/MediaInspector.svelte",
  "src/lib/platform/tauri/closeGuard.ts",
  "src/lib/workspaces/generator/GeneratorWorkspace.svelte",
  "src/lib/workspaces/generator/templates.ts",
  "src/lib/NewChooser.svelte",
  "src/lib/newChoices.ts",
  "src/lib/desk/create.ts",
  "src/lib/desk/Desk.svelte",
  "src/lib/desk/PageView.svelte",
  "src/lib/desk/fileActions.ts",
  "src/lib/desk/DownloadContent.svelte",
  "src/lib/HelpDialog.svelte",
  "src/lib/FormatsDialog.svelte",
  "src/lib/SettingsWindow.svelte",
  "src/lib/CombinePdfs.svelte",
  "src/routes/+page.svelte",
  // Transform (docs/REDESIGN.md 9) and Batch for text and spreadsheets.
  "src/lib/workspaces/transforms.ts",
  "src/lib/workspaces/batch/dataBatch.ts",
  "src/lib/workspaces/batch/naming.ts",
  "src/lib/platform/web/textHost.ts",
  "src/lib/platform/web/tableHost.ts",
  "src/lib/platform/web/batchHost.ts",
  "src/lib/platform/tauri/batchHost.ts",
];

/** String literals and Svelte markup text: the places UI copy lives. */
function uiStrings(source) {
  const withoutComments = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const literals = withoutComments.match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? [];
  const markup = [...withoutComments.matchAll(/>([^<>{}]+)</g)].map((match) => match[1]);
  return [...literals, ...markup];
}

test("the vocabulary itself uses no retired word", () => {
  const terms = [...Object.values(ACTIONS), ...Object.values(PLACES), ...Object.values(WORKSPACE_NAMES)];
  for (const term of terms) {
    assert.deepEqual(retiredPhrasesIn(term), [], `${term} is retired`);
  }
  for (const replacement of Object.values(RETIRED)) {
    assert.deepEqual(retiredPhrasesIn(replacement), [], `${replacement} is retired`);
  }
});

test("retired phrases match whole words and exact case", () => {
  assert.deepEqual(retiredPhrasesIn("Save a copy"), ["Save a copy"]);
  assert.deepEqual(retiredPhrasesIn("Save a Copy…"), []);
  assert.deepEqual(retiredPhrasesIn("GeneratorWorkspace.svelte"), []);
  assert.deepEqual(retiredPhrasesIn("EditFiles: Generator"), ["Generator"]);
});

test("workspace names and undo labels read as on screen", () => {
  assert.equal(workspaceName("table"), "Spreadsheet");
  assert.equal(workspaceName("media"), "Video & audio");
  assert.equal(workspaceName("generator"), "Templates");
  assert.equal(workspaceName(undefined), "File");
  assert.equal(undoLabel("undo", "Crop"), "Undo Crop");
  assert.equal(undoLabel("redo"), "Redo");
});

/** Every Svelte file and the listed modules: after Phase F all UI copy is swept. */
function uiFiles() {
  const svelte = [];
  const walk = (dir) => {
    for (const entry of readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".svelte")) svelte.push(path);
    }
  };
  walk("src");
  return [...new Set([...MIGRATED, ...svelte])];
}

// Engine and codec names stay out of UI copy (docs/REDESIGN.md 4, copy rules). The About
// panel's open-source credit is the one place they are named.
const ENGINE_NAMES = /\b(lopdf|Typst|libarchive|bsdtar|ffmpeg|FFmpeg|H\.264|HEVC|AAC|libx264|pdf\.js)\b|\d+p box\b/;
const CREDITS = new Set(["Typst (documents), FFmpeg (media), and libarchive (RAR)"]);

test("UI copy names no engine or codec", () => {
  for (const path of uiFiles()) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    for (const text of uiStrings(source)) {
      if (!/[a-z] [a-z]/i.test(text) || CREDITS.has(text.trim())) continue;
      assert.ok(!ENGINE_NAMES.test(text), `${path}: ${text.trim()}`);
    }
  }
});

test("migrated files use no retired word in their UI copy", () => {
  for (const path of uiFiles()) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    for (const text of uiStrings(source)) {
      assert.deepEqual(retiredPhrasesIn(text), [], `${path}: ${text.trim()}`);
    }
  }
});

test("menu and button commands use Title Case (docs/VISUAL_AUDIT.md 2.11 §8)", async () => {
  const { APPEARANCE_MENU } = await import("../src/lib/vocabulary.ts");
  assert.equal(ACTIONS.downloadOriginal, "Download Original");
  assert.equal(ACTIONS.getInfo, "Get Info");
  assert.equal(ACTIONS.addToDesktop, "Add to Desktop");
  assert.equal(ACTIONS.removeFromDesktop, "Remove from Desktop");
  assert.equal(ACTIONS.closeWindow, "Close Window");
  assert.equal(ACTIONS.compressFiles, "Compress Files…");
  assert.equal(ACTIONS.extract, "Extract All");
  assert.equal(ACTIONS.extractTo, "Extract To…");
  assert.equal(ACTIONS.showInFiles, "Show in Files");
  assert.equal(APPEARANCE_MENU.system, "Match System");
  const { TOOL_LABELS } = await import("../src/lib/workspaces/capabilities.ts");
  assert.equal(TOOL_LABELS.extract, ACTIONS.extract);
  assert.equal(TOOL_LABELS["extract-to"], ACTIONS.extractTo);
  const sort = (await import("../src/lib/workspaces/transforms.ts")).TRANSFORMS.find((def) => def.id === "sort-rows");
  assert.equal(sort.label, "Sort Rows…");
});

test("the native Tools menu uses the same labels as the desk", async () => {
  const { TOOL_LABELS } = await import("../src/lib/workspaces/capabilities.ts");
  const menu = readFileSync(new URL("../src-tauri/src/menu.rs", import.meta.url), "utf8");
  const block = menu.slice(menu.indexOf("pub const TOOL_ITEMS"), menu.indexOf("];", menu.indexOf("pub const TOOL_ITEMS")));
  const native = Object.fromEntries([...block.matchAll(/\("([^"]+)", "([^"]+)"/g)].map(([, id, label]) => [id, label]));
  assert.deepEqual(native, TOOL_LABELS);
});

test("save names read as on screen", async () => {
  const { copyName, exportName } = await import("../src/lib/vocabulary.ts");
  assert.equal(copyName("Budget.csv"), "Budget copy.csv");
  assert.equal(copyName("Budget.xlsx", "csv"), "Budget copy.csv");
  assert.equal(copyName("README"), "README copy");
  assert.equal(exportName("Budget.xlsx", "csv"), "Budget.csv");
});

test("native save panels open next to the source file", async () => {
  const { besideSource, describeWrite, folderOf } = await import("../src/lib/platform/tauri/paths.ts");
  assert.equal(besideSource("/Users/a/Documents/Budget.csv", "Budget copy.csv"), "/Users/a/Documents/Budget copy.csv");
  assert.equal(besideSource("C:\\Docs\\Budget.csv", "Budget copy.csv"), "C:\\Docs\\Budget copy.csv");
  assert.equal(besideSource("/Budget.csv", "x.csv"), "/x.csv");
  assert.equal(besideSource(undefined, "x.csv"), "x.csv");
  assert.equal(folderOf("Budget.csv"), "");
  assert.equal(describeWrite("/Users/a/Documents/Budget copy.csv"), "Budget copy.csv in Documents");
});

test("Transform items have one label each, named after the job", async () => {
  const { TRANSFORMS } = await import("../src/lib/workspaces/transforms.ts");
  for (const kind of ["table", "text"]) {
    const labels = TRANSFORMS.filter((def) => def.kind === kind).map((def) => def.label);
    assert.equal(new Set(labels).size, labels.length, `${kind} labels repeat`);
  }
  for (const def of TRANSFORMS) {
    assert.deepEqual(retiredPhrasesIn(def.label), [], def.label);
    assert.ok(!ENGINE_NAMES.test(def.label), def.label);
    assert.match(def.label, /^[A-Z]|^[a-z]+case$/, def.label);
  }
});

test("the native menu and shell tab use the vocabulary's word for Transform", () => {
  const menu = readFileSync(new URL("../src-tauri/src/menu.rs", import.meta.url), "utf8");
  assert.ok(menu.includes(`SubmenuBuilder::new(app, "${PLACES.transform}")`));
  for (const path of ["src/lib/ShellBar.svelte", "src/lib/desk/DeskWindow.svelte"]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.ok(!/>Transform</.test(source), `${path} spells out Transform`);
  }
});
