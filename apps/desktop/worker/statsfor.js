// statsfor.app server-side event forwarder for Cloudflare Workers.
// Zero dependencies. Never throws. Cleanly no-ops when STATSFOR_WRITE_KEY is unset.

const DEFAULT_INGEST_URL = "https://statsfor.app/_a/mcp";
const NAME_RE = /^[a-z0-9][a-z0-9_.:-]{0,39}$/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function cleanToken(value) {
  if (typeof value !== "string") return null;
  const normalized = value.toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return NAME_RE.test(normalized) ? normalized : null;
}

export async function sendStatsfor(payload, env) {
  const key = env?.STATSFOR_WRITE_KEY;
  if (!key) return false;
  try {
    const endpoint = env?.STATSFOR_INGEST_URL || DEFAULT_INGEST_URL;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(2500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function trackServerEvent(name, group, env, value) {
  if (!env?.STATSFOR_WRITE_KEY) return Promise.resolve(false);
  const safeName = cleanToken(name);
  if (!safeName) return Promise.resolve(false);
  const event = { type: "event", name: safeName };
  const safeGroup = cleanToken(group);
  if (safeGroup) event.group = safeGroup;
  if (typeof value === "number" && Number.isFinite(value)) event.value = value;
  return sendStatsfor(event, env);
}

export function trackServerError(path, message, env) {
  if (!env?.STATSFOR_WRITE_KEY) return Promise.resolve(false);
  const safeMessage = String(message || "Server error").replace(EMAIL_RE, "[email]").slice(0, 200);
  return sendStatsfor(
    {
      type: "site_error",
      kind: "server",
      path: String(path || "/").slice(0, 200),
      message: safeMessage,
    },
    env,
  );
}
