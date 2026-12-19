// alertfor.app error reporting for Cloudflare Workers and the same-origin client relay.
// Zero dependencies. Never throws.
//
// In production errors go over the ALERTFOR service binding to alertforapp's FamilyErrors
// entrypoint (same Cloudflare account, no key; the binding's props name the app). Outside
// Cloudflare, ALERTFOR_INGEST_KEY posts to the public ingest endpoint instead. With neither,
// reporting is off.

const DEFAULT_ENDPOINT = "https://alertfor.app/ingest";
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BLOB_URL_RE = /blob:https?:\/\/[^\s)"']+/g;
const QUERY_RE = /(\?[^\s)"'#]+)/g;

// Per-isolate sliding window to protect quota if a client enters an error loop.
const CLIENT_WINDOW_MS = 60_000;
const CLIENT_MAX_PER_WINDOW = 30;
const CLIENT_DEDUPE_MS = 30_000;
const clientTimestamps = [];
const recentFingerprints = new Map();

export function scrubText(value, maxLen) {
  let str;
  try {
    str = typeof value === "string" ? value : String(value ?? "");
  } catch {
    str = "[unprintable]";
  }
  return str
    .replace(EMAIL_RE, "[email]")
    .replace(BLOB_URL_RE, "blob:[redacted]")
    .replace(QUERY_RE, "")
    .slice(0, maxLen);
}

function scrubValue(value, depth = 0) {
  if (depth > 3) return "[depth]";
  if (value === null || value === undefined) return value;
  if (typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return scrubText(value, 300);
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => scrubValue(item, depth + 1));
  if (typeof value === "object") {
    const out = {};
    let count = 0;
    for (const [key, val] of Object.entries(value)) {
      if (count >= 20) break;
      out[scrubText(key, 60)] = scrubValue(val, depth + 1);
      count += 1;
    }
    return out;
  }
  return scrubText(value, 120);
}

function scrubBreadcrumbs(list) {
  if (!Array.isArray(list)) return undefined;
  return list.slice(-25).map((entry) => {
    if (!entry || typeof entry !== "object") return { msg: scrubText(entry, 200) };
    const out = { msg: scrubText(entry.msg ?? "", 200) };
    if (typeof entry.at === "number" || typeof entry.at === "string") out.at = entry.at;
    let extra = 0;
    for (const [k, v] of Object.entries(entry)) {
      if (k === "msg" || k === "at" || extra >= 6) continue;
      out[scrubText(k, 40)] = scrubValue(v, 1);
      extra += 1;
    }
    return out;
  });
}

/** True when this Worker can report: a FamilyErrors binding, or an ingest key. */
export function canReport(env) {
  return typeof env?.ALERTFOR?.report === "function" || Boolean(env?.ALERTFOR_INGEST_KEY);
}

async function postAlert(payloadObj, env) {
  if (typeof env?.ALERTFOR?.report === "function") {
    try {
      const payload = {
        error_type: payloadObj.error_type,
        message: payloadObj.message,
        stack: payloadObj.stack,
        ...(payloadObj.route === undefined ? {} : { route: payloadObj.route }),
        ...(payloadObj.release === undefined ? {} : { release: payloadObj.release }),
        ...(payloadObj.breadcrumbs === undefined ? {} : { breadcrumbs: payloadObj.breadcrumbs }),
        ...(payloadObj.context === undefined ? {} : { context: payloadObj.context }),
      };
      const result = await env.ALERTFOR.report(payload);
      return Boolean(result && result.status >= 200 && result.status < 300);
    } catch {
      return false;
    }
  }
  const key = env?.ALERTFOR_INGEST_KEY;
  if (!key) return false;
  try {
    const endpoint = env?.ALERTFOR_ENDPOINT || DEFAULT_ENDPOINT;
    const base = {
      error_type: payloadObj.error_type,
      message: payloadObj.message,
      stack: payloadObj.stack,
      ...(payloadObj.route === undefined ? {} : { route: payloadObj.route }),
      ...(payloadObj.release === undefined ? {} : { release: payloadObj.release }),
    };
    let body = JSON.stringify({
      ...base,
      ...(payloadObj.breadcrumbs === undefined ? {} : { breadcrumbs: payloadObj.breadcrumbs }),
      ...(payloadObj.context === undefined ? {} : { context: payloadObj.context }),
    });
    if (body.length > 30_000) body = JSON.stringify(base);
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Capture a Worker/server error and forward it to alertfor.app.
 * Best-effort, pre-truncated, PII-scrubbed, and never throws.
 */
export async function captureError(error, ctx = {}, env = undefined) {
  if (!canReport(env)) return false;
  const err = error instanceof Error ? error : new Error(scrubText(error, 500));
  const release = ctx.release ?? env.APP_RELEASE;
  return postAlert(
    {
      error_type: scrubText(err.name || "Error", 120),
      message: scrubText(err.message || "", 2000),
      stack: scrubText(err.stack || "", 12000),
      ...(ctx.route === undefined ? {} : { route: scrubText(ctx.route, 300) }),
      ...(release === undefined ? {} : { release: scrubText(release, 100) }),
      ...(ctx.breadcrumbs === undefined ? {} : { breadcrumbs: scrubBreadcrumbs(ctx.breadcrumbs) }),
      ...(ctx.context === undefined ? {} : { context: scrubValue(ctx.context) }),
    },
    env,
  );
}

function allowClientReport(fingerprint) {
  const now = Date.now();
  while (clientTimestamps.length && now - clientTimestamps[0] > CLIENT_WINDOW_MS) {
    clientTimestamps.shift();
  }
  if (clientTimestamps.length >= CLIENT_MAX_PER_WINDOW) return false;

  for (const [fp, ts] of recentFingerprints) {
    if (now - ts > CLIENT_DEDUPE_MS) recentFingerprints.delete(fp);
  }
  if (recentFingerprints.has(fingerprint)) return false;

  clientTimestamps.push(now);
  recentFingerprints.set(fingerprint, now);
  return true;
}

function browserFamily(ua) {
  if (!ua) return "unknown";
  if (/Edg\//i.test(ua)) return "edge";
  if (/Firefox\//i.test(ua)) return "firefox";
  if (/Chrome\//i.test(ua)) return "chrome";
  if (/Safari\//i.test(ua)) return "safari";
  return "other";
}

function isSameOriginClient(request, url) {
  const origin = request.headers.get("origin");
  if (origin) return origin === url.origin;
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === url.origin;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Handle POST /_ef/err from the editfiles.app browser client.
 * Validates same-origin, scrubs PII, rate-limits, and forwards to alertfor.app in background.
 */
export async function handleClientErrorRelay(request, url, env, ctx) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
  }
  if (!isSameOriginClient(request, url)) {
    return new Response("Forbidden", { status: 403 });
  }
  if (!canReport(env)) {
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  }

  let raw;
  try {
    raw = await request.text();
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!raw || raw.length > 32_768) {
    return new Response(null, { status: 413 });
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!data || typeof data !== "object") {
    return new Response(null, { status: 400 });
  }

  const errorType = scrubText(data.error_type || "ClientError", 120);
  const message = scrubText(data.message || "Unknown client error", 2000);
  const stack = scrubText(data.stack || "", 12000);
  const route = scrubText(data.route || "/desk", 300);
  const release = scrubText(data.release || env.APP_RELEASE || "web", 100);
  const fingerprint = `${errorType}|${route}|${message.slice(0, 120)}`;

  if (!allowClientReport(fingerprint)) {
    return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
  }

  const context = {
    ...(data.context && typeof data.context === "object" ? scrubValue(data.context) : {}),
    source: "browser",
    browser: browserFamily(request.headers.get("user-agent") || ""),
    ...(request.cf?.colo ? { colo: String(request.cf.colo) } : {}),
  };

  const payload = {
    error_type: errorType,
    message,
    stack,
    route,
    release,
    breadcrumbs: scrubBreadcrumbs(data.breadcrumbs),
    context,
  };

  const job = postAlert(payload, env);
  if (ctx?.waitUntil) ctx.waitUntil(job);
  else await job;

  return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
}
