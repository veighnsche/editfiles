// The one source of truth for file-size limits (docs/LARGE_FILES_PLAN.md 3.8 and 4.1).
//
// Numbers live in limits.json so the Rust side reads the same file with include_str!.
// Messages live here, so every host says the same thing in the same words.

import limits from "./limits.json" with { type: "json" };
import { formatBytes, formatCount } from "./format.ts";

export type LimitHost = "native" | "web";
export type KindId = keyof typeof limits.kinds;
export type OperationId = keyof typeof limits.operations;
export type LimitUnit = "bytes" | "pages" | "files" | "megapixels" | "seconds";

export { limits as LIMITS };

function hostKey(host: LimitHost): "native" | "web" {
  return host === "web" ? "web" : "native";
}

/** The largest kind size that opens on `host`, or null when there is no app cap. */
export function openLimit(kind: KindId, host: LimitHost): number | null {
  return limits.kinds[kind][hostKey(host)].openBytes;
}

/** The size above which the file opens read-only, when the kind has one. */
export function readOnlyAbove(kind: KindId): number | null {
  const entry = limits.kinds[kind] as { readOnlyAbove?: number };
  return entry.readOnlyAbove ?? null;
}

/** The editable size for a kind, when it is smaller than what opens. */
export function editLimit(kind: KindId): number | null {
  const entry = limits.kinds[kind] as { editBytes?: number };
  return entry.editBytes ?? null;
}

export function operationLimit(operation: OperationId, host: LimitHost): number | null {
  return limits.operations[operation][hostKey(host)];
}

export function operationLabel(operation: OperationId): string {
  return limits.operations[operation].label;
}

export function operationKind(operation: OperationId): KindId {
  return limits.operations[operation].kind as KindId;
}

export function operationUnit(operation: OperationId): LimitUnit {
  return limits.operations[operation].unit as LimitUnit;
}

/** "PDF" for one, "PDFs" for many: everyday words, no jargon. */
export function kindLabel(kind: KindId, plural = false): string {
  const entry = limits.kinds[kind];
  return plural ? entry.plural : entry.label;
}

/** "here" on the desktop app, "in the browser" on the web. */
export function hostPlace(host: LimitHost): string {
  return host === "web" ? "in the browser" : "here";
}

export function formatLimit(unit: LimitUnit, value: number): string {
  if (unit === "bytes") return formatBytes(value);
  if (unit === "pages") return `${formatCount(value)} ${value === 1 ? "page" : "pages"}`;
  if (unit === "files") return `${formatCount(value)} ${value === 1 ? "file" : "files"}`;
  if (unit === "seconds") return `${formatCount(value)} ${value === 1 ? "second" : "seconds"}`;
  return `${formatCount(value)} MP`;
}

function nextStepFor(kind: KindId, host: LimitHost): string {
  const step = limits.kinds[kind][hostKey(host)].nextStep;
  return step ? ` ${step}` : "";
}

/**
 * Refused at open (docs/LARGE_FILES_PLAN.md 4.1):
 * "This PDF is 600 MB. EditFiles opens PDFs up to 512 MB here. Use a smaller PDF."
 */
export function tooLargeAtOpen(options: {
  kind: KindId;
  size: number;
  host: LimitHost;
  /** Overrides the kind's open cap, for a check that happens at open but belongs to one kind of file. */
  cap?: number | null;
  /** Overrides the kind's next step. */
  nextStep?: string | null;
}): string {
  const cap = options.cap === undefined ? openLimit(options.kind, options.host) : options.cap;
  const label = kindLabel(options.kind);
  const plural = kindLabel(options.kind, true);
  const first = `This ${label} is ${formatBytes(options.size)}.`;
  if (cap === null) return first;
  const next =
    options.nextStep === null
      ? ""
      : options.nextStep
        ? ` ${options.nextStep}`
        : nextStepFor(options.kind, options.host);
  return `${first} EditFiles opens ${plural} up to ${formatBytes(cap)} ${hostPlace(options.host)}.${next}`;
}

/**
 * Refused for one operation (docs/LARGE_FILES_PLAN.md 4.1):
 * "Split Every Page works on PDFs up to 500 pages in the browser."
 */
export function tooLargeForOperation(options: {
  operation: OperationId;
  host: LimitHost;
  /** Overrides the operation's cap, for a host that knows the file's actual limit. */
  cap?: number | null;
  nextStep?: string | null;
}): string {
  const unit = operationUnit(options.operation);
  const cap = options.cap === undefined ? operationLimit(options.operation, options.host) : options.cap;
  const label = operationLabel(options.operation);
  const plural = kindLabel(operationKind(options.operation), true);
  if (cap === null) return `${label} cannot run on this file.`;
  const place = options.host === "web" ? " in the browser" : "";
  const next = options.nextStep ? ` ${options.nextStep}` : "";
  return `${label} works on ${plural} up to ${formatLimit(unit, cap)}${place}.${next}`;
}

/**
 * Opened read-only (docs/LARGE_FILES_PLAN.md 4.1, decision 4):
 * "This file is 1.2 GB, so it opens read-only. Editing works on files up to 64 MB."
 */
export function readOnlyMessage(size: number, cap = editLimit("text")): string {
  const limit = cap ?? 67108864;
  return `This file is ${formatBytes(size)}, so it opens read-only. Editing works on files up to ${formatBytes(limit)}.`;
}

/**
 * Not enough storage (docs/LARGE_FILES_PLAN.md 4.1):
 * "There isn't enough browser storage for clip.mov (3.1 GB, 1.4 GB free). Remove files from the desk, or use the desktop app."
 */
export function storageMessage(options: {
  name: string;
  size: number;
  free: number;
  nextStep?: string;
}): string {
  const next = options.nextStep ?? "Remove files from the desk, or use the desktop app.";
  return `There isn't enough browser storage for ${options.name} (${formatBytes(options.size)}, ${formatBytes(options.free)} free). ${next}`;
}

/** A long job's warning (docs/LARGE_FILES_PLAN.md 4.1): never a modal. */
export function softWarning(operation: string, size: number): string {
  return `${operation} on a ${formatBytes(size)} file can take a few minutes.`;
}

/** Cancel's honest report (docs/LARGE_FILES_PLAN.md 4.1). */
export function cancelledMessage(output = "Nothing was written."): string {
  return `Cancelled. ${output}`;
}

/** The units a kind's Help line names, so Help and the checks cannot drift apart. */
export function sizeHelpLines(host: LimitHost): string[] {
  const lines: string[] = [];
  const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  for (const key of Object.keys(limits.kinds) as KindId[]) {
    const cap = openLimit(key, host);
    if (cap !== null) lines.push(`${sentenceCase(kindLabel(key, true))}: up to ${formatBytes(cap)}.`);
  }
  for (const key of Object.keys(limits.operations) as OperationId[]) {
    const cap = operationLimit(key, host);
    if (cap !== null) {
      lines.push(`${operationLabel(key)}: ${kindLabel(operationKind(key), true)} up to ${formatLimit(operationUnit(key), cap)}.`);
    }
  }
  return lines;
}

/** The File sizes topic in Help, generated from limits.json. */
export function sizesHelp(host: LimitHost): string {
  const where = host === "web" ? "in the browser" : "in the desktop app";
  return `These are the limits ${where}. ${sizeHelpLines(host).join(" ")}`;
}
