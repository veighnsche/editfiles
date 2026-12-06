import {
  createTypstCompiler,
  loadFonts,
  type TypstCompiler,
} from "@myriaddreamin/typst.ts";
import template from "../../../src-tauri/templates/generator.typ?raw";
import { wasmAssetUrl } from "./wasm";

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
        getModule: () => wasmAssetUrl("desk-assets/typst-core/typst_ts_web_compiler_bg.wasm"),
        beforeBuild: [await loadFontsFromAssets()],
      });
      return compiler;
    })().catch((error) => {
      compilerPromise = null;
      throw error;
    });
  }
  return compilerPromise;
}

export async function generateTypstPdf(data: unknown): Promise<Uint8Array> {
  const compiler = await getCompiler();
  compiler.resetShadow();
  compiler.addSource("/main.typ", template);
  compiler.mapShadow("/data.json", new TextEncoder().encode(JSON.stringify(data)));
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
        : "The document could not be generated.";
    throw new Error(message);
  }
  return new Uint8Array(result.result);
}
