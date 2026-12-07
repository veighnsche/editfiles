import { stageEngine, ENGINES } from "./engines.mjs";

// The Typst fonts are small and versioned by the repository; only the compiler WASM is an
// engine asset.
const engine = ENGINES.find((entry) => entry.name === "typst-core");
await stageEngine(engine);
console.log("Copied the Typst compiler WASM.");
