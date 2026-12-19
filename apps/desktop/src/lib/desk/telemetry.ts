// Client-side telemetry (statsfor.app) and error reporting (alertfor.app) for editfiles.app.
//
// Privacy invariants:
// - Never runs inside the Tauri desktop app (stays 100% offline/local-only).
// - Never runs under WebDriver / automated tests or non-production localhost.
// - Never sends file names, file contents, emails, or personal identifiers.
// - Best-effort: never throws and never blocks user operations.

const APP_VERSION = "1.3.0";
const CANONICAL_HOST = "editfiles.app";
const ERROR_RELAY_PATH = "/_ef/err";
const TOKEN_RE = /^[a-z0-9][a-z0-9_.:-]{0,39}$/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BLOB_URL_RE = /blob:https?:\/\/[^\s)"']+/g;
const MAX_BREADCRUMBS = 20;
const MAX_ERRORS_PER_SESSION = 15;

export interface TelemetryBreadcrumb {
  at: number;
  msg: string;
  [key: string]: unknown;
}

export interface ErrorReportOptions {
  subsystem: string;
  operation?: string;
  kind?: string;
  ext?: string;
  extra?: Record<string, unknown>;
}

declare global {
  interface Window {
    statsfor?: ((name: string, options?: { value?: number; group?: string }) => void) & {
      q?: unknown[];
    };
  }
}

const breadcrumbs: TelemetryBreadcrumb[] = [];
const reportedFingerprints = new Set<string>();
let reportedCount = 0;
let globalsInstalled = false;

function isDesktopRuntime(): boolean {
  if (typeof window === "undefined") return false;
  if ("__TAURI_INTERNALS__" in window) return true;
  if (location.protocol === "tauri:" || location.hostname === "tauri.localhost") return true;
  return / Tauri /i.test(navigator.userAgent);
}

export function isWebTelemetryEnabled(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof navigator !== "undefined" && navigator.webdriver) return false;
  if (isDesktopRuntime()) return false;
  return location.hostname === CANONICAL_HOST;
}

export function sanitizeToken(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return TOKEN_RE.test(cleaned) ? cleaned : undefined;
}

function scrub(text: unknown, maxLen: number): string {
  let value: string;
  try {
    value = typeof text === "string" ? text : String(text ?? "");
  } catch {
    value = "[unprintable]";
  }
  return value
    .replace(EMAIL_RE, "[email]")
    .replace(BLOB_URL_RE, "blob:[redacted]")
    .slice(0, maxLen);
}

export function addBreadcrumb(msg: string, data?: Record<string, string | number | boolean>): void {
  if (typeof window === "undefined") return;
  const entry: TelemetryBreadcrumb = { at: Date.now(), msg: scrub(msg, 120) };
  if (data) {
    for (const [key, value] of Object.entries(data)) {
      entry[key] = typeof value === "string" ? scrub(value, 60) : value;
    }
  }
  breadcrumbs.push(entry);
  if (breadcrumbs.length > MAX_BREADCRUMBS) breadcrumbs.shift();
}

/**
 * Send a cookieless custom event to statsfor.app on editfiles.app.
 * Safe no-op in Tauri, SSR, dev localhost, and Playwright.
 */
export function trackEvent(name: string, group?: string, value?: number): void {
  const safeName = sanitizeToken(name);
  if (!safeName) return;
  const safeGroup = sanitizeToken(group);
  addBreadcrumb(safeGroup ? `${safeName}:${safeGroup}` : safeName);
  if (!isWebTelemetryEnabled()) return;
  try {
    const fn = window.statsfor;
    if (typeof fn !== "function") return;
    const opts: { group?: string; value?: number } = {};
    if (safeGroup) opts.group = safeGroup;
    if (typeof value === "number" && Number.isFinite(value)) opts.value = value;
    fn(safeName, Object.keys(opts).length ? opts : undefined);
  } catch {
    // Analytics must never throw.
  }
}

function isIgnorableError(error: unknown): boolean {
  if (!error) return false;
  const name = (error as { name?: string } | null)?.name;
  if (name === "AbortError" || name === "JobCancelledError") return true;
  return false;
}

function normalizeError(error: unknown): { type: string; message: string; stack: string } {
  if (error instanceof Error) {
    return {
      type: scrub(error.name || "Error", 120),
      message: scrub(error.message || "Error", 2000),
      stack: scrub(error.stack || "", 12000),
    };
  }
  if (typeof ErrorEvent !== "undefined" && error instanceof ErrorEvent) {
    const inner = error.error;
    if (inner instanceof Error) {
      return {
        type: scrub(inner.name || "ErrorEvent", 120),
        message: scrub(inner.message || error.message || "Worker error", 2000),
        stack: scrub(inner.stack || `${error.filename || ""}:${error.lineno || 0}:${error.colno || 0}`, 12000),
      };
    }
    const loc = error.filename ? `${scrub(error.filename, 200)}:${error.lineno}:${error.colno}` : "";
    return {
      type: "ErrorEvent",
      message: scrub(error.message || "Unhandled error event", 2000),
      stack: loc,
    };
  }
  if (error && typeof error === "object" && "message" in error) {
    const obj = error as { name?: unknown; message?: unknown; stack?: unknown };
    return {
      type: scrub(obj.name || "Error", 120),
      message: scrub(obj.message || "Error", 2000),
      stack: scrub(obj.stack || "", 12000),
    };
  }
  return {
    type: "Error",
    message: scrub(error || "Unknown error", 2000),
    stack: "",
  };
}

function sendErrorPayload(payload: Record<string, unknown>): void {
  const body = JSON.stringify(payload);
  try {
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const ok = navigator.sendBeacon(ERROR_RELAY_PATH, new Blob([body], { type: "text/plain" }));
      if (ok) return;
    }
    void fetch(ERROR_RELAY_PATH, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body,
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Error reporting must never throw.
  }
}

/**
 * Report any error anywhere in editfiles.app to alertfor.app (via same-origin Worker relay)
 * and record an `app_error` count grouped by subsystem in statsfor.app.
 */
export function reportError(error: unknown, options: ErrorReportOptions): void {
  if (isIgnorableError(error)) return;
  const subsystem = sanitizeToken(options.subsystem) ?? "app";
  const normalized = normalizeError(error);
  const fingerprint = `${subsystem}|${normalized.type}|${normalized.message.slice(0, 140)}`;
  addBreadcrumb(`error:${subsystem}`, {
    ...(options.operation ? { op: options.operation } : {}),
    type: normalized.type,
  });

  if (!isWebTelemetryEnabled()) return;
  if (reportedFingerprints.has(fingerprint) || reportedCount >= MAX_ERRORS_PER_SESSION) return;
  reportedFingerprints.add(fingerprint);
  reportedCount += 1;

  // Also record in statsfor.app by subsystem.
  try {
    window.statsfor?.("app_error", { group: subsystem });
  } catch {
    // Ignore.
  }

  const route = typeof location !== "undefined" ? location.pathname.slice(0, 200) : "/";
  const context: Record<string, unknown> = {
    subsystem,
    ...(options.operation ? { operation: scrub(options.operation, 80) } : {}),
    ...(options.kind ? { kind: sanitizeToken(options.kind) ?? scrub(options.kind, 40) } : {}),
    ...(options.ext ? { ext: sanitizeToken(options.ext) ?? scrub(options.ext, 20) } : {}),
    crossOriginIsolated: typeof crossOriginIsolated === "boolean" ? crossOriginIsolated : undefined,
    standalone:
      typeof window !== "undefined" &&
      (window.matchMedia?.("(display-mode: standalone)").matches || false),
    ...(options.extra ?? {}),
  };

  sendErrorPayload({
    error_type: `${subsystem}:${normalized.type}`.slice(0, 120),
    message: normalized.message,
    stack: normalized.stack,
    route,
    release: APP_VERSION,
    breadcrumbs: breadcrumbs.slice(-MAX_BREADCRUMBS),
    context,
  });
}

/**
 * Report a Web Worker crash (ErrorEvent or MessageEvent) with the worker's error details.
 */
export function reportWorkerError(
  subsystem: string,
  event: ErrorEvent | MessageEvent | Event,
  operation = "worker_crash",
): void {
  if (typeof ErrorEvent !== "undefined" && event instanceof ErrorEvent) {
    reportError(event, { subsystem, operation });
    return;
  }
  const type = event?.type || "worker_error";
  reportError(new Error(`Worker ${type} in ${subsystem}`), { subsystem, operation });
}

/**
 * Wrap every function on a web workspace host so any rejected promise or thrown error is
 * reported to alertfor.app even when the Svelte workspace catches it and shows a toast.
 */
export function wrapHostErrors<T extends object>(
  subsystem: string,
  host: T,
  meta: { kind?: string; ext?: string } = {},
): T {
  return new Proxy(host, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function" || prop === "notify" || prop === "showMenu" || prop === "dispose" || prop === "isActive") {
        return value;
      }
      const operation = String(prop);
      return function wrappedHostMethod(this: unknown, ...args: unknown[]) {
        try {
          const result = value.apply(target, args);
          if (result && typeof (result as PromiseLike<unknown>).then === "function") {
            return (result as Promise<unknown>).catch((error: unknown) => {
              reportError(error, { subsystem, operation, ...meta });
              throw error;
            });
          }
          return result;
        } catch (error) {
          reportError(error, { subsystem, operation, ...meta });
          throw error;
        }
      };
    },
  });
}

/**
 * Install global error listeners for uncaught exceptions, failed static resources,
 * and unhandled promise rejections. Idempotent.
 */
export function installGlobalErrorCapture(): void {
  if (typeof window === "undefined" || globalsInstalled) return;
  globalsInstalled = true;

  window.addEventListener(
    "error",
    (event: Event) => {
      if (event instanceof ErrorEvent && (event.error || event.message)) {
        reportError(event, { subsystem: "global", operation: "window_error" });
        return;
      }
      // Resource load error (e.g. failed JS chunk, CSS, or script tag). Skip user blob URLs.
      const target = event.target;
      if (target instanceof HTMLScriptElement || target instanceof HTMLLinkElement) {
        const rawUrl = target instanceof HTMLScriptElement ? target.src : target.href;
        if (!rawUrl || rawUrl.startsWith("blob:")) return;
        let path = rawUrl;
        try {
          const parsed = new URL(rawUrl, location.href);
          path = `${parsed.origin === location.origin ? "" : parsed.origin}${parsed.pathname}`;
        } catch {
          // Keep rawUrl truncated below.
        }
        reportError(new Error(`Failed to load ${target.tagName.toLowerCase()}: ${path}`), {
          subsystem: "resource",
          operation: "asset_load",
          extra: { tag: target.tagName.toLowerCase(), asset: scrub(path, 200) },
        });
      }
    },
    true,
  );

  window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    reportError(event.reason ?? new Error("Unhandled promise rejection"), {
      subsystem: "unhandled",
      operation: "promise_rejection",
    });
  });
}
