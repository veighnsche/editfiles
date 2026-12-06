import assert from "node:assert/strict";
import test from "node:test";
import { CAPABILITIES } from "../src/lib/desk/capabilities.ts";

test("every capability has a native and browser plan", () => {
  assert.ok(CAPABILITIES.length > 0);
  for (const capability of CAPABILITIES) {
    assert.ok(capability.engine, `${capability.id} has no engine`);
    assert.notEqual(capability.native, "unavailable", `${capability.id} is native-only`);
    assert.notEqual(capability.web, "unavailable", `${capability.id} is unavailable on web`);
    if (capability.web === "planned") {
      assert.ok(capability.plan, `${capability.id} has no delivery phase`);
    }
  }
});

test("the shipped parity surface is ready on both platforms", () => {
  const shipped = CAPABILITIES.filter((capability) => capability.web === "ready");
  const ids = shipped.map((capability) => capability.id);
  assert.ok(ids.includes("pdf.manipulate"));
  assert.ok(ids.includes("table.read"));
  assert.ok(ids.includes("table.write"));
  for (const capability of shipped) {
    assert.equal(capability.native, "ready", `${capability.id} is not native-ready`);
  }
});

test("the parity gate has no planned capabilities left", () => {
  const planned = CAPABILITIES.filter(
    (capability) => capability.native !== "ready" || capability.web !== "ready",
  );
  assert.deepEqual(planned, []);
});
