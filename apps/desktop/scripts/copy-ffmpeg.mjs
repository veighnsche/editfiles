import { stageEngine, ENGINES } from "./engines.mjs";

// ffmpeg's JS shim and WASM core share one hash, so a core bump changes both URLs.
const engine = ENGINES.find((entry) => entry.name === "media-core");
await stageEngine(engine);
console.log("Copied the ffmpeg WASM core.");
