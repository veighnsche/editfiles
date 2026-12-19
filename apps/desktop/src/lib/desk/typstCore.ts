import {
  createTypstCompiler,
  loadFonts,
  type TypstCompiler,
} from "@myriaddreamin/typst.ts";
import template from "../../../src-tauri/templates/generator.typ?raw";
import tableTemplate from "../../../src-tauri/templates/table.typ?raw";
import markdownTemplate from "../../../src-tauri/templates/markdown.typ?raw";
import { engineAsset, wasmAssetUrl } from "./wasm";
import { reportError, trackEvent } from "./telemetry";

let compilerPromise: Promise<TypstCompiler> | null = null;

async function loadFontsFromAssets() {
  const fonts = [
    "LibertinusSerif-Regular.otf",
    "LibertinusSerif-Bold.otf",
    "LibertinusSerif-Italic.otf",
    "LibertinusSerif-BoldItalic.otf",
  ].map((font) => wasmAssetUrl(`desk-assets/typst-core/fonts/${font}`));
  return loadFonts(fonts, { assets: false });
}

async function getCompiler(): Promise<TypstCompiler> {
  if (!compilerPromise) {
    compilerPromise = (async () => {
      const compiler = createTypstCompiler();
      await compiler.init({
        getModule: () => engineAsset("typst-core", "typst_ts_web_compiler_bg.wasm"),
        beforeBuild: [await loadFontsFromAssets()],
      });
      trackEvent("engine_load", "typst");
      return compiler;
    })().catch((error) => {
      compilerPromise = null;
      reportError(error, { subsystem: "typst", operation: "load_compiler" });
      throw error;
    });
  }
  return compilerPromise;
}

export async function generateTypstPdf(data: unknown): Promise<Uint8Array> {
  return compile(template, JSON.stringify(data), "The document could not be generated.");
}

/** Typeset a sheet as a PDF: `data` is core-table's typstTableData. */
export async function typesetTable(data: string): Promise<Uint8Array> {
  return compile(tableTemplate, data, "The PDF could not be made.");
}

/** Typeset Markdown as a PDF: `data` is `{ title, body }` with core-text's Typst markup. */
export async function typesetMarkdown(data: string): Promise<Uint8Array> {
  return compile(markdownTemplate, data, "The PDF could not be made.");
}

async function compile(source: string, data: string, failure: string): Promise<Uint8Array> {
  const compiler = await getCompiler();
  compiler.resetShadow();
  compiler.addSource("/main.typ", source);
  compiler.mapShadow("/data.json", new TextEncoder().encode(data));
  const result = await compiler.compile({
    mainFilePath: "/main.typ",
    root: "/",
    format: 1 as never,
    diagnostics: "unix",
  });
  if (!result?.result) {
    const message =
      typeof result?.diagnostics === "string"
        ? result.diagnostics
        : failure;
    const error = new Error(message);
    reportError(error, { subsystem: "typst", operation: "compile" });
    throw error;
  }
  return new Uint8Array(result.result);
}
