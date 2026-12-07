import { stageEngine, ENGINES } from "./engines.mjs";

// Ship the MVP and EH builds. `selectBundle` picks EH where WASM exception handling is
// available (the large-file path needs it) and falls back to MVP elsewhere. Both bundles
// are engine assets, so both land under the same content hash and a bump moves both URLs.
const engine = ENGINES.find((entry) => entry.name === "duckdb");
await stageEngine(engine);
console.log("Copied the DuckDB WASM bundle.");
