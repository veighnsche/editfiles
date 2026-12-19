/**
 * Resilient external-change watcher for an open file.
 *
 * Designed for concurrent external writers (AI agents, build tools, formatters, git):
 * - Compares size, millisecond/nanosecond mtime, and Unix inode so same-length atomic
 *   replacements are never missed.
 * - Waits for writes to settle before auto-reloading, coalescing rapid bursts so the UI
 *   does not thrash or parse half-written files.
 * - Serializes checks/reloads single-flight and queues one follow-up check if a trigger
 *   arrives mid-reload.
 * - Retries with backoff if a reload hits a transient read error instead of silently
 *   advancing the known signature.
 * - Tolerates brief atomic-replace unlinks and surfaces a non-destructive missing state
 *   only when the file stays gone.
 */

export type FileSignature = {
  exists: boolean;
  size: number;
  modifiedMs: number;
  modifiedNanos: number;
  inode: string | null;
};

export function signaturesEqual(a: FileSignature | null, b: FileSignature | null): boolean {
  if (!a || !b) return false;
  return (
    a.exists === b.exists &&
    a.size === b.size &&
    a.modifiedMs === b.modifiedMs &&
    a.modifiedNanos === b.modifiedNanos &&
    a.inode === b.inode
  );
}

export type DiskWatcherOptions = {
  readSignature: (path: string) => Promise<FileSignature>;
  hasUnsavedEdits: () => boolean;
  onReload: () => Promise<boolean>;
  onConflict: () => void;
  onSizeChange?: (size: number) => void;
  onMissingChange?: (missing: boolean) => void;
  isVisible?: () => boolean;
  pollMs?: number;
  settleMs?: number;
  retryMs?: number;
  maxRetryMs?: number;
  missingThreshold?: number;
};

export type DiskWatcher = {
  start: (path: string) => void;
  stop: () => void;
  checkNow: () => Promise<void>;
  beginSave: () => void;
  endSave: (path?: string) => Promise<void>;
  applyManualReload: () => Promise<boolean>;
};

export function createDiskWatcher(options: DiskWatcherOptions): DiskWatcher {
  const pollMs = options.pollMs ?? 2500;
  const settleMs = options.settleMs ?? 400;
  const baseRetryMs = options.retryMs ?? 600;
  const maxRetryMs = options.maxRetryMs ?? 3000;
  const missingThreshold = options.missingThreshold ?? 2;
  const isVisible = options.isVisible ?? (() => true);

  let watchedPath = "";
  let generation = 0;
  let knownSignature: FileSignature | null = null;
  let pendingSignature: FileSignature | null = null;
  let checking = false;
  let saving = false;
  let recheckQueued = false;
  let missingPolls = 0;
  let reportedMissing = false;
  let forceReloadOnReturn = false;
  let retryDelayMs = baseRetryMs;

  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  function clearScheduledTimers() {
    clearTimeout(settleTimer);
    clearTimeout(retryTimer);
    settleTimer = undefined;
    retryTimer = undefined;
  }

  function setMissing(next: boolean) {
    if (reportedMissing === next) return;
    reportedMissing = next;
    options.onMissingChange?.(next);
  }

  async function refreshKnown(path: string, gen: number): Promise<void> {
    if (!path) return;
    try {
      const sig = await options.readSignature(path);
      if (gen !== generation || watchedPath !== path) return;
      if (sig.exists) {
        knownSignature = sig;
        missingPolls = 0;
        setMissing(false);
      }
    } catch {
      // Ignore transient errors while external writers replace the file.
    }
  }

  function scheduleSettle(gen: number) {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      if (gen !== generation) return;
      void checkNow();
    }, settleMs);
  }

  function scheduleRetry(gen: number) {
    clearTimeout(retryTimer);
    const delay = retryDelayMs;
    retryDelayMs = Math.min(maxRetryMs, Math.round(retryDelayMs * 1.6));
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (gen !== generation) return;
      void checkNow();
    }, delay);
  }

  async function checkNow(): Promise<void> {
    if (!watchedPath || saving) return;
    if (checking) {
      recheckQueued = true;
      return;
    }
    const path = watchedPath;
    const gen = generation;
    checking = true;
    recheckQueued = false;
    try {
      const next = await options.readSignature(path);
      if (gen !== generation || watchedPath !== path || saving) return;

      if (!next.exists) {
        pendingSignature = null;
        clearTimeout(settleTimer);
        settleTimer = undefined;
        missingPolls += 1;
        if (missingPolls >= missingThreshold) {
          forceReloadOnReturn = true;
          setMissing(true);
        } else {
          // Re-check quickly to distinguish a brief atomic replace from a real deletion.
          scheduleSettle(gen);
        }
        return;
      }

      missingPolls = 0;
      if (reportedMissing) {
        setMissing(false);
      }

      if (!knownSignature) {
        knownSignature = next;
        return;
      }

      if (!forceReloadOnReturn && signaturesEqual(knownSignature, next)) {
        pendingSignature = null;
        clearTimeout(settleTimer);
        settleTimer = undefined;
        retryDelayMs = baseRetryMs;
        return;
      }

      options.onSizeChange?.(next.size);

      if (options.hasUnsavedEdits()) {
        knownSignature = next;
        forceReloadOnReturn = false;
        pendingSignature = null;
        clearScheduledTimers();
        retryDelayMs = baseRetryMs;
        options.onConflict();
        return;
      }

      // Wait for external writers to finish writing before reloading so we don't
      // thrash or read a half-written file.
      if (!signaturesEqual(pendingSignature, next)) {
        pendingSignature = next;
        scheduleSettle(gen);
        return;
      }

      pendingSignature = null;
      clearTimeout(settleTimer);
      settleTimer = undefined;

      const reloaded = await options.onReload();
      if (gen !== generation || watchedPath !== path) return;

      if (reloaded) {
        knownSignature = next;
        forceReloadOnReturn = false;
        retryDelayMs = baseRetryMs;
        clearTimeout(retryTimer);
        retryTimer = undefined;
      } else {
        // Keep knownSignature unchanged so we retry once the external writer finishes.
        scheduleRetry(gen);
      }
    } catch {
      // Ignore transient stat errors while another process replaces the file.
    } finally {
      checking = false;
      if (recheckQueued && gen === generation && !saving && watchedPath === path) {
        recheckQueued = false;
        void checkNow();
      }
    }
  }

  return {
    start(path: string) {
      generation += 1;
      const gen = generation;
      watchedPath = path;
      knownSignature = null;
      pendingSignature = null;
      checking = false;
      recheckQueued = false;
      missingPolls = 0;
      forceReloadOnReturn = false;
      retryDelayMs = baseRetryMs;
      setMissing(false);
      clearInterval(pollTimer);
      clearScheduledTimers();
      void refreshKnown(path, gen);
      pollTimer = setInterval(() => {
        if (isVisible()) void checkNow();
      }, pollMs);
    },

    stop() {
      generation += 1;
      watchedPath = "";
      knownSignature = null;
      pendingSignature = null;
      checking = false;
      recheckQueued = false;
      missingPolls = 0;
      forceReloadOnReturn = false;
      clearInterval(pollTimer);
      pollTimer = undefined;
      clearScheduledTimers();
    },

    checkNow,

    beginSave() {
      saving = true;
      pendingSignature = null;
      recheckQueued = false;
      clearScheduledTimers();
    },

    async endSave(path?: string) {
      const target = path ?? watchedPath;
      const gen = generation;
      try {
        if (target && target === watchedPath) {
          await refreshKnown(target, gen);
        }
      } finally {
        saving = false;
      }
    },

    async applyManualReload(): Promise<boolean> {
      if (!watchedPath) return false;
      const path = watchedPath;
      const gen = generation;
      pendingSignature = null;
      clearScheduledTimers();
      const reloaded = await options.onReload();
      if (reloaded && gen === generation && watchedPath === path) {
        await refreshKnown(path, gen);
        retryDelayMs = baseRetryMs;
      }
      return reloaded;
    },
  };
}
