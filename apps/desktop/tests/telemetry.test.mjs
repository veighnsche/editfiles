import assert from "node:assert/strict";
import test from "node:test";
import { captureError, handleClientErrorRelay, scrubText } from "../worker/alertfor.js";
import { trackServerError, trackServerEvent } from "../worker/statsfor.js";
import { sanitizeToken, wrapHostErrors } from "../src/lib/desk/telemetry.ts";

test("scrubText strips emails, blob URLs and query strings", () => {
  const input = "User alice@example.com failed on blob:https://editfiles.app/abc-123 at /desk?token=secret";
  const out = scrubText(input, 500);
  assert.ok(!out.includes("alice@example.com"));
  assert.ok(!out.includes("abc-123"));
  assert.ok(!out.includes("token=secret"));
  assert.ok(out.includes("[email]"));
  assert.ok(out.includes("blob:[redacted]"));
});

test("sanitizeToken normalizes statsfor event names and groups", () => {
  assert.equal(sanitizeToken("Media:Trim"), "media:trim");
  assert.equal(sanitizeToken("HEIC -> JPG"), "heic-jpg");
  assert.equal(sanitizeToken(""), undefined);
  assert.equal(sanitizeToken("   "), undefined);
});

test("captureError and statsfor forwarders no-op cleanly without secrets", async () => {
  assert.equal(await captureError(new Error("boom"), { route: "GET /desk" }, {}), false);
  assert.equal(await trackServerEvent("engine_fetch", "duckdb", {}), false);
  assert.equal(await trackServerError("/desk", "boom", {}), false);
});

test("handleClientErrorRelay rejects cross-origin and forwards valid same-origin reports", async () => {
  const url = new URL("https://editfiles.app/_ef/err");
  const badOrigin = new Request(url, {
    method: "POST",
    headers: { origin: "https://evil.example" },
    body: JSON.stringify({ message: "nope" }),
  });
  const forbidden = await handleClientErrorRelay(badOrigin, url, { ALERTFOR_INGEST_KEY: "test-key" });
  assert.equal(forbidden.status, 403);

  const unconfigured = new Request(url, {
    method: "POST",
    headers: { origin: "https://editfiles.app" },
    body: JSON.stringify({ message: "hi" }),
  });
  const noContent = await handleClientErrorRelay(unconfigured, url, {});
  assert.equal(noContent.status, 204);

  const sent = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    sent.push({ target: String(target), init });
    return new Response(null, { status: 202 });
  };
  try {
    const good = new Request(url, {
      method: "POST",
      headers: { origin: "https://editfiles.app", "user-agent": "Mozilla/5.0 Chrome/130.0" },
      body: JSON.stringify({
        error_type: "pdf:Error",
        message: "Failed for user@test.com",
        stack: "at blob:https://editfiles.app/uuid-1",
        route: "/desk",
        release: "1.3.0",
        breadcrumbs: [{ at: 1, msg: "file_open:pdf" }],
        context: { subsystem: "pdf" },
      }),
    });
    const res = await handleClientErrorRelay(good, url, { ALERTFOR_INGEST_KEY: "test-key" });
    assert.equal(res.status, 202);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].target, "https://alertfor.app/ingest");
    const body = JSON.parse(sent[0].init.body);
    assert.equal(body.error_type, "pdf:Error");
    assert.ok(!body.message.includes("user@test.com"));
    assert.ok(!body.stack.includes("uuid-1"));
    assert.equal(body.context.source, "browser");
    assert.equal(body.context.browser, "chrome");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("errors go over the ALERTFOR FamilyErrors binding without a key or fetch", async () => {
  const reports = [];
  const env = {
    APP_RELEASE: "1.3.0",
    ALERTFOR: {
      async report(payload) {
        reports.push(payload);
        return { status: 202 };
      },
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("fetch must not be used when the binding exists");
  };
  try {
    assert.equal(await captureError(new Error("r2 missing for a@b.co"), { route: "GET /desk-assets/x", context: { layer: "r2-engines" } }, env), true);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].error_type, "Error");
    assert.equal(reports[0].route, "GET /desk-assets/x");
    assert.equal(reports[0].release, "1.3.0");
    assert.equal(reports[0].context.layer, "r2-engines");
    assert.ok(!reports[0].message.includes("a@b.co"));

    const url = new URL("https://editfiles.app/_ef/err");
    const good = new Request(url, {
      method: "POST",
      headers: { origin: "https://editfiles.app" },
      body: JSON.stringify({ error_type: "media:Error", message: "decode failed", route: "/desk" }),
    });
    const res = await handleClientErrorRelay(good, url, env);
    assert.equal(res.status, 202);
    assert.equal(reports.length, 2);
    assert.equal(reports[1].context.source, "browser");

    env.ALERTFOR.report = async () => ({ status: 503, error: "no_operator_account" });
    assert.equal(await captureError(new Error("later"), {}, env), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("wrapHostErrors rethrows errors transparently", async () => {
  const host = wrapHostErrors("pdf", {
    async fail() {
      throw new Error("corrupt pdf");
    },
    ok() {
      return 42;
    },
  });
  assert.equal(host.ok(), 42);
  await assert.rejects(() => host.fail(), /corrupt pdf/);
});
