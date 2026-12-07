// The shared job contract (docs/LARGE_FILES_PLAN.md 3.7). A host method that can take a
// while accepts JobOptions: an AbortSignal that really stops the work, and a progress
// callback that reports at most every 400 ms. Nothing here knows about a host.

export interface JobProgress {
  done: number;
  /** Absent when the engine cannot know the total: show the count, not a percentage. */
  total?: number;
  /** What is happening now, in sentence case: "Extracting 12 of 40 files". */
  label: string;
}

export interface JobOptions {
  signal?: AbortSignal;
  onProgress?: (progress: JobProgress) => void;
}

/** A stop the user asked for. `name` is AbortError so existing catch blocks see it. */
export class JobCancelledError extends Error {
  override name = "AbortError";

  constructor(message = "Cancelled.") {
    super(message);
  }
}

export function isJobCancelled(error: unknown): boolean {
  return (
    error instanceof JobCancelledError ||
    (typeof error === "object" && error !== null && (error as { name?: string }).name === "AbortError")
  );
}

/** Throw when the caller's signal has been aborted. Call between pieces of work. */
export function checkJob(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new JobCancelledError();
}

/** Report progress only when the job is still wanted. */
export function reportProgress(
  options: JobOptions | undefined,
  progress: JobProgress,
): void {
  if (!options?.onProgress) return;
  if (options.signal?.aborted) return;
  options.onProgress(progress);
}
