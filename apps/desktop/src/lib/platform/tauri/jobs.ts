// Native jobs: a Tauri Channel for progress and cancel_job for a stop that really stops
// (docs/LARGE_FILES_PLAN.md 3.1 and 3.7). The Rust side is src-tauri/src/jobs.rs.

import { Channel, invoke } from "@tauri-apps/api/core";
import {
  JobCancelledError,
  type JobOptions,
  type JobProgress,
} from "../../workspaces/jobs";

export type TauriJobEvent =
  | { event: "started"; total?: number | null }
  | { event: "progress"; done?: number; total?: number | null; label?: string }
  | { event: "finished" }
  | { event: "failed"; message?: string };

let sequence = 0;

function jobId(): string {
  const random =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${(sequence += 1)}`;
  return `job-${random}`;
}

function progressOf(event: TauriJobEvent): JobProgress | null {
  if (event.event !== "progress") return null;
  return {
    done: event.done ?? 0,
    total: event.total ?? undefined,
    label: event.label ?? "",
  };
}

function isCancelledError(error: unknown): boolean {
  if (error instanceof JobCancelledError) return true;
  if (typeof error === "string") return /^cancelled\.?$/i.test(error.trim());
  return false;
}

/**
 * Run a native command that accepts `{ job, onEvent }`. The command must honour the job's
 * cancel flag; `signal` triggers `cancel_job`. Resolves the command's result.
 */
export async function runTauriJob<T>(
  command: string,
  args: Record<string, unknown>,
  options: JobOptions = {},
): Promise<T> {
  const job = jobId();
  const channel = new Channel<TauriJobEvent>();
  channel.onmessage = (event) => {
    const progress = progressOf(event);
    if (progress) options.onProgress?.(progress);
  };

  const abort = () => {
    void invoke("cancel_job", { job }).catch(() => undefined);
  };
  if (options.signal?.aborted) throw new JobCancelledError();
  options.signal?.addEventListener("abort", abort, { once: true });

  try {
    return await invoke<T>(command, { ...args, job, onEvent: channel });
  } catch (error) {
    if (options.signal?.aborted || isCancelledError(error)) throw new JobCancelledError();
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", abort);
    channel.onmessage = () => undefined;
  }
}

/** Debug builds: a destination supplied by EF_TEST_DESTINATION instead of a save panel. */
export async function debugDestination(): Promise<string | null> {
  if (!import.meta.env.DEV) return null;
  try {
    return await invoke<string | null>("debug_destination");
  } catch {
    return null;
  }
}
