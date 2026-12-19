<script lang="ts">
  // Plain-text editor: CodeMirror renders only the visible lines, so a large file stays
  // responsive while it is edited. Find and Replace, the shared edit menu, monospace and
  // line numbers for code and data files, and a status bar with the file's encoding and
  // line endings. Files too large to edit open in the read-only LargeTextView.
  import { onDestroy, onMount, tick } from "svelte";
  import type { TextDoc, TextHost, WorkspaceMenuItem } from "../contracts";
  import { ACTIONS, copyName } from "../../vocabulary";
  import { cancelledMessage, readOnlyMessage } from "../../limits";
  import {
    MARKDOWN_PREVIEW_KEY,
    TEXT_READ_ONLY_KEY,
    countText,
    findPattern,
    isCodeExt,
    isTooLargeForEditing,
    looksMinified,
    type LargeTextInfo,
    type TextDescription,
  } from "./textFormat";
  import { foldExtensions, foldKeymap, languageExtensions } from "./textLanguage";
  import { isJobCancelled, type JobProgress } from "../jobs";
  import JobStatus from "../JobStatus.svelte";
  import TransformPanel from "../TransformPanel.svelte";
  import FindBar from "../FindBar.svelte";
  import LargeTextView from "./LargeTextView.svelte";
  import StructuredTreeView from "./StructuredTreeView.svelte";
  import { Compartment, EditorState, StateEffect, StateField } from "@codemirror/state";
  import {
    Decoration,
    EditorView,
    drawSelection,
    highlightSpecialChars,
    keymap,
    lineNumbers,
    type DecorationSet,
    type ViewUpdate,
  } from "@codemirror/view";
  import { defaultKeymap, history, historyKeymap, indentWithTab, redo as redoCommand, undo as undoCommand } from "@codemirror/commands";
  import { RegExpCursor, SearchCursor } from "@codemirror/search";
  import {
    TEXT_CONVERSIONS,
    firstOption,
    initialSettings,
    needsPanel,
    textFormatFor,
    transformById,
    type TextOp,
    type TextProblem,
    type TextTarget,
    type TextSaveFormat,
    type TransformDef,
    type TransformSettings,
    type TransformSummary,
  } from "../transforms";

  export let doc: TextDoc;
  export let host: TextHost;
  export let showFooter = true;
  export let onSummary:
    | ((summary: {
        encoding: string;
        lineEnding: string;
        lines: number;
        words: number;
        characters: number;
        headings: { level: number; text: string; line: number }[];
      }) => void)
    | undefined = undefined;

  const code = isCodeExt(doc.ext);
  const structuredFormat = textFormatFor(doc.ext);
  const markdown = structuredFormat === "markdown";
  const formattable = structuredFormat === "json" || structuredFormat === "xml";
  const validatable =
    structuredFormat === "json" ||
    structuredFormat === "ndjson" ||
    structuredFormat === "yaml" ||
    structuredFormat === "xml";
  const formatName =
    structuredFormat
      ? ({ json: "JSON", ndjson: "NDJSON", yaml: "YAML", xml: "XML" } as Record<string, string>)[structuredFormat] ??
        structuredFormat.toUpperCase()
      : "";
  const FIND_LIMIT = 5000;
  /** Above this, passive validation waits for explicit Validate so giant files stay snappy. */
  const AUTO_VALIDATE_CAP = 5 * 1024 * 1024;
  /** Above this, edits still work but the whole-string status counts wait for a pause. */
  const STATUS_PAUSE = 400;
  const formatNumber = (value: number) => value.toLocaleString("en-US");

  function initialReadOnly(): boolean {
    try {
      return typeof localStorage !== "undefined" && localStorage.getItem(TEXT_READ_ONLY_KEY) === "1";
    } catch {
      return false;
    }
  }

  function initialPreviewMode(startReadOnly: boolean): "off" | "side" | "only" {
    if (!markdown) return "off";
    try {
      const stored = typeof localStorage !== "undefined" ? localStorage.getItem(MARKDOWN_PREVIEW_KEY) : null;
      if (stored === "off" || stored === "side" || stored === "only") return stored;
    } catch {
      // Ignore storage errors.
    }
    return startReadOnly ? "only" : "off";
  }

  /** The text read before the editor mounted, and what Save a Copy/revert fall back to. */
  let text = "";
  let loading = true;
  let error = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  let countTimer: ReturnType<typeof setTimeout> | undefined;
  let selectionTimer: ReturnType<typeof setTimeout> | undefined;
  let validateTimer: ReturnType<typeof setTimeout> | undefined;
  let validateRun = 0;
  let description: TextDescription | null = null;
  let validation: { state: "idle" | "valid" | "invalid"; problem: TextProblem | null } = {
    state: "idle",
    problem: null,
  };

  let editorHost: HTMLDivElement | undefined;
  let view: EditorView | undefined;
  let formattedHost: HTMLDivElement | undefined;
  let formattedView: EditorView | undefined;

  let wrap = !code;
  let lineNumbersOn = code;
  let readOnly = initialReadOnly();
  let foldable = false;
  let viewMode: "raw" | "formatted" | "tree" = "raw";
  let formattedText = "";
  let formattedAuto = false;
  let treeSource = "";
  let treeView: { focusFilter: () => Promise<void> } | undefined;
  let hasText = false;
  let zoom = 1;
  const ZOOM_MIN = 0.75;
  const ZOOM_MAX = 2;
  const ZOOM_STEP = 0.125;
  let copied = false;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let goOpen = false;
  let goValue = 1;
  let goInput: HTMLInputElement | undefined;
  let caret = { line: 1, column: 1 };
  let lineCount = 1;
  let counts = { words: 0, characters: 0 };
  let selectedLength = 0;
  let selectedCounts: { words: number; characters: number } | null = null;

  // ---- Markdown preview: beside the text, or instead of it ----
  let previewMode: "off" | "side" | "only" = initialPreviewMode(readOnly);
  let previewHtml = "";
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let previewRun = 0;

  // ---- Find and Replace ----
  interface Match {
    from: number;
    to: number;
  }
  let findOpen = false;
  let replaceOpen = false;
  let query = "";
  let replacement = "";
  let matchCase = false;
  let useRegex = false;
  let current = -1;
  let matches: Match[] = [];
  let patternError = "";
  let findTimer: ReturnType<typeof setTimeout> | undefined;
  let findBar: { focus: () => Promise<void>; focusQuery: () => void } | undefined;

  // ---- Large read-only text ----
  let largeInfo: LargeTextInfo | null = null;
  let largeEligible = false;
  let largeOpening = false;
  let openProgress: JobProgress = { done: 0, label: "Reading the file" };
  let openController: AbortController | null = null;
  let largeView: { find: () => Promise<void>; openGoTo: () => Promise<void>; copyLine: () => Promise<void> } | undefined;

  // ---- Editor wiring ----

  const wrapCompartment = new Compartment();
  const gutterCompartment = new Compartment();
  const foldCompartment = new Compartment();
  const languageCompartment = new Compartment();
  const readOnlyCompartment = new Compartment();
  const formattedWrapCompartment = new Compartment();
  const formattedGutterCompartment = new Compartment();

  /** The CodeMirror view currently shown to the user (Formatted read-only view or Raw editor). */
  function activeView(): EditorView | undefined {
    return viewMode === "formatted" ? formattedView ?? view : view;
  }

  $: effectiveReadOnly = readOnly || viewMode !== "raw";

  /** Highlights every match while Find is open, with the current one stronger. */
  const matchEffect = StateEffect.define<{ matches: Match[]; active: number }>();
  const matchMark = Decoration.mark({ class: "cm-find-match" });
  const matchMarkActive = Decoration.mark({ class: "cm-find-active" });
  const matchField = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, transaction) {
      let next = value.map(transaction.changes);
      for (const effect of transaction.effects) {
        if (!effect.is(matchEffect)) continue;
        const active = effect.value.active >= 0 ? effect.value.matches[effect.value.active] : null;
        const ranges = effect.value.matches
          .filter((match) => match.to > match.from)
          .map((match) =>
            (active && match.from === active.from && match.to === active.to ? matchMarkActive : matchMark).range(
              match.from,
              match.to,
            ),
          );
        next = Decoration.set(ranges, true);
      }
      return next;
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  function editorTheme() {
    return EditorView.theme({
      "&": {
        height: "100%",
        backgroundColor: "transparent",
        color: "var(--text-primary)",
        fontFamily: code ? "var(--font-mono)" : "var(--font-ui)",
        fontSize: "calc(var(--text-sm) * var(--text-zoom, 1))",
        fontWeight: "400",
        lineHeight: code ? "1.6" : "1.65",
      },
      "&.cm-focused": { outline: "none" },
      ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", overflow: "auto" },
      ".cm-content": { padding: "16px 20px", caretColor: "var(--text-primary)" },
      ".cm-line": { padding: "0" },
      ".cm-gutters": {
        backgroundColor: "var(--bg-subtle)",
        color: "var(--text-secondary)",
        border: "none",
        borderRight: "1px solid var(--border-subtle)",
        paddingTop: "16px",
      },
      ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 12px", minWidth: "20px" },
      ".cm-foldGutter .cm-gutterElement": { padding: "0 4px 0 2px", cursor: "pointer" },
      ".cm-matchingBracket": { backgroundColor: "var(--syntax-bracket-bg)", borderRadius: "var(--radius-inline)" },
      ".cm-foldPlaceholder": {
        backgroundColor: "var(--bg-subtle)",
        border: "1px solid var(--border-strong)",
        borderRadius: "var(--radius-inline)",
        color: "var(--text-secondary)",
        padding: "0 4px",
        margin: "0 2px",
      },
    });
  }

  function wrapExtensions() {
    return wrap ? EditorView.lineWrapping : [];
  }

  function gutterExtensions() {
    return lineNumbersOn ? lineNumbers() : [];
  }

  function findKeymap() {
    return [
      {
        key: "Mod-f",
        run: () => {
          void find();
          return true;
        },
      },
      {
        key: "Alt-Mod-f",
        run: () => {
          void find(true);
          return true;
        },
      },
      {
        key: "Mod-g",
        run: () => {
          if (!findOpen) return false;
          stepFind(1);
          return true;
        },
      },
      {
        key: "Shift-Mod-g",
        run: () => {
          if (!findOpen) return false;
          stepFind(-1);
          return true;
        },
      },
      {
        key: "Alt-Mod-g",
        run: () => {
          void goToLine();
          return true;
        },
      },
      {
        key: "Shift-Mod-c",
        run: () => {
          void copyAll();
          return true;
        },
      },
      {
        key: "Mod-e",
        run: () => {
          toggleReadOnly();
          return true;
        },
      },
      {
        key: "Escape",
        run: () => {
          if (goOpen) {
            goOpen = false;
            activeView()?.focus();
            return true;
          }
          if (!findOpen) return false;
          closeFind();
          return true;
        },
      },
      {
        key: "Shift-F10",
        run: () => {
          const target = activeView();
          if (!host.showMenu || !target) return false;
          const rect = target.dom.getBoundingClientRect();
          openEditorMenu(rect.left + 32, rect.top + 44);
          return true;
        },
      },
    ];
  }

  function extensions(sample = text) {
    const lang = languageExtensions(doc.ext, sample.slice(0, 2048));
    foldable = lang.foldable;
    return [
      wrapCompartment.of(wrapExtensions()),
      gutterCompartment.of(gutterExtensions()),
      foldCompartment.of(foldExtensions(foldable)),
      languageCompartment.of(lang.extensions),
      readOnlyCompartment.of(EditorState.readOnly.of(readOnly)),
      history(),
      drawSelection(),
      highlightSpecialChars(),
      matchField,
      EditorState.tabSize.of(4),
      EditorView.contentAttributes.of({
        spellcheck: code ? "false" : "true",
        autocapitalize: "off",
        "aria-label": `Edit ${doc.name}`,
      }),
      editorTheme(),
      keymap.of([
        ...findKeymap(),
        ...foldKeymap,
        ...(code ? [indentWithTab] : []),
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      EditorView.updateListener.of(onUpdate),
      EditorView.domEventHandlers({
        contextmenu(event) {
          if (!host.showMenu) return false;
          event.preventDefault();
          openEditorMenu(event.clientX, event.clientY);
          return true;
        },
        beforeinput(event) {
          if (readOnly) {
            event.preventDefault();
            return true;
          }
          // The shell's Undo/Redo menu sends document.execCommand; route it to editor history.
          if (event.inputType === "historyUndo" && view) {
            event.preventDefault();
            undoCommand(view);
            return true;
          }
          if (event.inputType === "historyRedo" && view) {
            event.preventDefault();
            redoCommand(view);
            return true;
          }
          return false;
        },
      }),
    ];
  }

  function formattedExtensions(sample: string) {
    const lang = languageExtensions(doc.ext, sample.slice(0, 2048));
    return [
      formattedWrapCompartment.of(wrapExtensions()),
      formattedGutterCompartment.of(gutterExtensions()),
      foldExtensions(lang.foldable),
      lang.extensions,
      EditorState.readOnly.of(true),
      drawSelection(),
      highlightSpecialChars(),
      matchField,
      EditorState.tabSize.of(2),
      EditorView.contentAttributes.of({
        spellcheck: "false",
        autocapitalize: "off",
        "aria-label": `Formatted view of ${doc.name}`,
      }),
      editorTheme(),
      keymap.of([...findKeymap(), ...foldKeymap, ...defaultKeymap]),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet && viewMode === "formatted") updateCaret(update.state);
      }),
      EditorView.domEventHandlers({
        contextmenu(event) {
          if (!host.showMenu) return false;
          event.preventDefault();
          openEditorMenu(event.clientX, event.clientY);
          return true;
        },
      }),
    ];
  }

  function makeState(value: string): EditorState {
    return EditorState.create({ doc: value, extensions: extensions(value) });
  }

  function mountEditor(value: string) {
    if (view || !editorHost) return;
    view = new EditorView({ state: makeState(value), parent: editorHost });
    hasText = view.state.doc.length > 0;
    lineCount = view.state.doc.lines;
    updateCaret(view.state);
    scheduleStatus();
    scheduleValidation(0);
    if (markdown && previewMode !== "off") queuePreviewFromEditor();
    if (findOpen) queueFind();
  }

  /** Every full document read goes through here, so the untracked text is never stale. */
  function docText(): string {
    return view ? view.state.doc.toString() : text;
  }

  function docLength(): number {
    return view ? view.state.doc.length : text.length;
  }

  function docSlice(from: number, to: number): string {
    return view ? view.state.sliceDoc(from, to) : text.slice(from, to);
  }

  function onUpdate(update: ViewUpdate) {
    if (update.docChanged) {
      hasText = update.state.doc.length > 0;
      lineCount = update.state.doc.lines;
      queueSave();
      scheduleStatus();
      scheduleValidation();
      if (findOpen && viewMode === "raw") queueFind();
      if (markdown && previewMode !== "off") queuePreviewFromEditor();
    }
    if ((update.selectionSet || update.docChanged) && viewMode === "raw") updateCaret(update.state);
  }

  function updateCaret(state: EditorState) {
    const main = state.selection.main;
    const line = state.doc.lineAt(main.head);
    caret = { line: line.number, column: main.head - line.from + 1 };
    selectedLength = main.to - main.from;
    clearTimeout(selectionTimer);
    if (!selectedLength) {
      selectedCounts = null;
      return;
    }
    selectionTimer = setTimeout(() => {
      if (!view) return;
      const now = view.state.selection.main;
      const length = now.to - now.from;
      selectedLength = length;
      if (length > 2_000_000) {
        selectedCounts = null;
        return;
      }
      selectedCounts = countText(view.state.sliceDoc(now.from, now.to));
    }, 200);
  }

  function scheduleStatus() {
    clearTimeout(countTimer);
    countTimer = setTimeout(refreshStatus, STATUS_PAUSE);
  }

  function extractHeadings(source: string): { level: number; text: string; line: number }[] {
    if (!markdown) return [];
    const list: { level: number; text: string; line: number }[] = [];
    let inFence = false;
    const lines = source.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const match = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
      if (match) list.push({ level: match[1].length, text: match[2], line: i + 1 });
    }
    return list;
  }

  /** Word and character counts are the one whole-file cost, so they wait for a pause. */
  function refreshStatus() {
    if (!view) return;
    const currentText = view.state.doc.toString();
    lineCount = view.state.doc.lines;
    counts = countText(currentText);
    onSummary?.({
      encoding: shownDescription?.encoding ?? description?.encoding ?? "UTF-8",
      lineEnding: shownDescription?.lineEnding ?? description?.lineEnding ?? "LF",
      lines: lineCount,
      words: counts.words,
      characters: counts.characters,
      headings: extractHeadings(currentText),
    });
  }

  // ---- Saving ----

  /** Tell the host the file changed, and save the working copy after a pause. */
  function queueSave() {
    const length = docLength();
    clearTimeout(noteTimer);
    if (length <= 1_048_576) host.noteChange?.(docText());
    else noteTimer = setTimeout(() => host.noteChange?.(docText()), 80);
    clearTimeout(timer);
    timer = setTimeout(() => {
      void host.saveWorking(docText());
    }, 300);
  }

  function flushSave() {
    if (loading || largeInfo || !view) return;
    clearTimeout(timer);
    clearTimeout(noteTimer);
    const value = docText();
    host.noteChange?.(value);
    void host.saveWorking(value);
  }

  /** Save: write the edits into the file, or fall back to Save a Copy where the host can't. */
  export async function save(): Promise<boolean> {
    if (largeInfo) {
      host.notify(readOnlyMessage(largeInfo.bytes));
      return false;
    }
    if (loading || largeOpening || error) return false;
    clearTimeout(timer);
    clearTimeout(noteTimer);
    const value = docText();
    if (!host.save) {
      await saveCopy();
      return false;
    }
    try {
      const saved = await host.save(value);
      // A save can change the encoding (to UTF-8): read the status again from the file.
      if (saved && host.describeText) {
        description = (await host.describeText().catch(() => null)) ?? description;
        saveFormat = {};
        host.setSaveFormat?.(saveFormat);
      }
      return saved;
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The file could not be saved."));
      return false;
    }
  }

  /** Save a Copy: a new file with the edits; this window keeps the original. */
  export async function saveCopy() {
    if (largeInfo) {
      host.notify(readOnlyMessage(largeInfo.bytes));
      return;
    }
    if (loading || largeOpening || error) return;
    try {
      await host.saveCopy(docText(), copyName(doc.name));
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The copy could not be saved."));
    }
  }

  /** Revert to Original: drop every edit and show the opened version again. */
  export async function revert() {
    if (largeInfo || largeOpening) return;
    clearTimeout(timer);
    clearTimeout(noteTimer);
    try {
      await host.revert?.();
      const original = (await host.readText()).replace(/\r\n?/g, "\n");
      text = original;
      if (view) {
        view.setState(makeState(original));
        hasText = view.state.doc.length > 0;
        updateCaret(view.state);
        lineCount = view.state.doc.lines;
        refreshStatus();
        scheduleValidation(0);
        if (markdown && previewMode !== "off") queuePreviewFromEditor();
        if (viewMode === "formatted") void enterFormattedView(true);
        else if (viewMode === "tree") treeSource = original;
      }
      host.noteChange?.(original);
      await host.saveWorking(original);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The original could not be restored."));
    }
  }

  /** Reload the file from disk (for live reload when changed externally). */
  export async function reloadFromDisk(): Promise<boolean> {
    if (loading || largeOpening) return false;
    if (largeInfo) {
      try {
        await host.closeLarge?.().catch(() => undefined);
        largeInfo = null;
        await openLargeDocument();
        return true;
      } catch {
        return false;
      }
    }
    try {
      const fresh = (await host.readText()).replace(/\r\n?/g, "\n");
      text = fresh;
      description = (await host.describeText?.().catch(() => null)) ?? description;
      if (view) {
        const scrollTop = view.scrollDOM.scrollTop;
        const head = Math.min(view.state.selection.main.head, fresh.length);
        view.setState(makeState(fresh));
        view.dispatch({ selection: { anchor: head } });
        view.scrollDOM.scrollTop = scrollTop;
        updateCaret(view.state);
      }
      hasText = fresh.length > 0;
      lineCount = view ? view.state.doc.lines : fresh.split("\n").length;
      refreshStatus();
      scheduleValidation(0);
      if (markdown && previewMode !== "off") queuePreviewFromEditor();
      if (viewMode === "formatted") void enterFormattedView(true);
      else if (viewMode === "tree") treeSource = fresh;
      host.noteChange?.(fresh);
      await host.saveWorking(fresh);
      return true;
    } catch (err) {
      // If an external writer grew the file past the edit cap, switch to the large-file reader.
      const message = err instanceof Error ? err.message : String(err ?? "");
      if (host.openLarge && /read-only|too large|limit/i.test(message)) {
        try {
          await openLargeDocument();
          return true;
        } catch {
          return false;
        }
      }
      // Ignore transient read errors while another process finishes writing.
      return false;
    }
  }

  /** Put the caret at `line` (1-based), e.g. from the File Info Markdown outline. */
  export function jumpToLine(line: number) {
    const switched = viewMode !== "raw" || (markdown && previewMode === "only");
    if (viewMode !== "raw") exitFormattedView();
    if (markdown && previewMode === "only") {
      previewMode = "side";
      queuePreviewFromEditor();
    }
    if (switched) {
      void tick().then(() => {
        view?.requestMeasure();
        goTo(line, 1);
      });
    } else {
      goTo(line, 1);
    }
  }

  /** Replace the text, for example to undo a revert. */
  export function setText(next: string) {
    if (largeInfo || largeOpening) return;
    text = next;
    if (!view) {
      queueSave();
      return;
    }
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next },
      selection: { anchor: next.length },
    });
    view.focus();
  }

  export function currentText(): string {
    return largeInfo ? "" : docText();
  }

  export function undo() {
    if (view) {
      undoCommand(view);
      view.focus();
    }
  }

  export function redo() {
    if (view) {
      redoCommand(view);
      view.focus();
    }
  }

  export function zoomIn() {
    zoom = Math.min(ZOOM_MAX, Math.round((zoom + ZOOM_STEP) * 1000) / 1000);
    void tick().then(() => {
      view?.requestMeasure();
      formattedView?.requestMeasure();
    });
  }

  export function zoomOut() {
    zoom = Math.max(ZOOM_MIN, Math.round((zoom - ZOOM_STEP) * 1000) / 1000);
    void tick().then(() => {
      view?.requestMeasure();
      formattedView?.requestMeasure();
    });
  }

  export function actualSize() {
    zoom = 1;
    void tick().then(() => {
      view?.requestMeasure();
      formattedView?.requestMeasure();
    });
  }

  async function writeClipboard(value: string, message: string, flashButton = false) {
    if (!value) {
      host.notify("Nothing to copy.");
      return;
    }
    try {
      if (host.copyText) await host.copyText(value);
      else await navigator.clipboard.writeText(value);
      if (flashButton) {
        copied = true;
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => (copied = false), 1500);
      }
      host.notify(message);
    } catch {
      host.notify("The clipboard isn't available here. Select all and use ⌘C instead.");
    }
  }

  export async function copyAll() {
    if (largeInfo) {
      await largeView?.copyLine();
      return;
    }
    if (loading || largeOpening || error) return;
    const value = viewMode === "formatted" && formattedText ? formattedText : docText();
    const message =
      viewMode === "formatted" && formattedText
        ? `Copied formatted ${doc.name}.`
        : `Copied all the text of ${doc.name}.`;
    await writeClipboard(value, message, true);
  }

  async function copyFormattedVariant(kind: "pretty" | "minified") {
    if (!formattable || !host.transformText) return;
    try {
      const op: TextOp =
        kind === "pretty"
          ? { kind: "pretty-print", format: structuredFormat!, indent: "2" }
          : { kind: "minify", format: structuredFormat! };
      const result = await host.transformText(docText(), op);
      await writeClipboard(
        result.text,
        kind === "pretty" ? `Copied formatted ${doc.name}.` : `Copied minified ${doc.name}.`,
      );
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "Could not format this file."));
    }
  }

  export async function goToLine() {
    if (largeInfo) {
      await largeView?.openGoTo();
      return;
    }
    const target = activeView();
    if (loading || largeOpening || error || !target) return;
    goOpen = true;
    goValue = caret.line;
    await tick();
    goInput?.focus();
    goInput?.select();
  }

  function submitGoToLine() {
    goOpen = false;
    const targetLine = Math.round(Number(goValue) || 1);
    if (viewMode === "tree") {
      exitFormattedView();
      void tick().then(() => {
        view?.requestMeasure();
        goTo(targetLine, 1);
      });
      return;
    }
    goTo(targetLine, 1);
  }

  function goKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      submitGoToLine();
    } else if (event.key === "Escape") {
      event.preventDefault();
      goOpen = false;
      activeView()?.focus();
    }
  }

  // ---- Non-destructive Formatted view (JSON / XML) and Read-only toggle ----

  function setReadOnly(next: boolean, announce = false) {
    readOnly = next;
    view?.dispatch({ effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(readOnly)) });
    if (readOnly && replaceOpen) replaceOpen = false;
    if (announce) host.notify(readOnly ? "Read-only mode on." : "Editing enabled.");
  }

  function toggleReadOnly() {
    if (viewMode !== "raw") {
      exitFormattedView();
      if (readOnly) setReadOnly(false, true);
      return;
    }
    setReadOnly(!readOnly, true);
  }

  function enterTreeView() {
    if (!formattable) return;
    formattedView?.destroy();
    formattedView = undefined;
    treeSource = docText();
    viewMode = "tree";
    if (replaceOpen) replaceOpen = false;
  }

  async function enterFormattedView(silent = false) {
    if (!formattable || !host.transformText || !structuredFormat) return;
    try {
      const result = await host.transformText(docText(), {
        kind: "pretty-print",
        format: structuredFormat,
        indent: "2",
      });
      formattedText = result.text;
      formattedAuto = silent;
      viewMode = "formatted";
      if (replaceOpen) replaceOpen = false;
      await tick();
      formattedView?.destroy();
      formattedView = undefined;
      if (formattedHost) {
        formattedView = new EditorView({
          state: EditorState.create({ doc: formattedText, extensions: formattedExtensions(formattedText) }),
          parent: formattedHost,
        });
        lineCount = formattedView.state.doc.lines;
        updateCaret(formattedView.state);
        if (findOpen) queueFind();
      }
    } catch (err) {
      if (viewMode === "formatted") exitFormattedView();
      if (!silent) {
        host.notify(err instanceof Error ? err.message : String(err || "Fix syntax errors to view formatted."));
      }
    }
  }

  function exitFormattedView() {
    if (viewMode === "raw") return;
    viewMode = "raw";
    formattedAuto = false;
    formattedView?.destroy();
    formattedView = undefined;
    if (view) {
      lineCount = view.state.doc.lines;
      updateCaret(view.state);
      if (findOpen) queueFind();
      void tick().then(() => view?.requestMeasure());
    }
  }

  function applyFormattedToFile() {
    if (!view || !formattedText) return;
    if (readOnly) setReadOnly(false);
    const next = formattedText;
    exitFormattedView();
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next },
      selection: { anchor: 0 },
    });
    view.focus();
    host.notify(`Formatted ${doc.name}.`);
  }

  // ---- Passive validation for JSON, NDJSON, YAML, XML ----

  function scheduleValidation(delay = 500) {
    if (!validatable || !host.validateText || !structuredFormat) return;
    clearTimeout(validateTimer);
    if (docLength() > AUTO_VALIDATE_CAP) {
      validation = { state: "idle", problem: null };
      return;
    }
    validateTimer = setTimeout(async () => {
      if (!host.validateText || !structuredFormat) return;
      const run = (validateRun += 1);
      try {
        const problem = await host.validateText(docText(), structuredFormat);
        if (run !== validateRun) return;
        validation = problem ? { state: "invalid", problem } : { state: "valid", problem: null };
      } catch {
        if (run === validateRun) validation = { state: "idle", problem: null };
      }
    }, delay);
  }

  function jumpToProblem() {
    const problem = validation.problem;
    if (!problem) return;
    const switched = viewMode !== "raw";
    if (switched) exitFormattedView();
    host.notify(`Not valid ${formatName}. Line ${problem.line}, column ${problem.column}: ${problem.message}.`);
    if (switched) {
      void tick().then(() => {
        view?.requestMeasure();
        goTo(problem.line, problem.column);
      });
    } else {
      goTo(problem.line, problem.column);
    }
  }

  // ---- Transform (docs/REDESIGN.md 9.4) ----
  // Line transforms run on the selected lines, or on the whole file when nothing is
  // selected. The result goes in through the editor, so it is one Undo step.
  let panelDef: TransformDef | null = null;
  let panelSettings: TransformSettings = {};
  let panelRange: [number, number] = [0, 0];
  let panelLines: string[][] = [];
  let panelScope = "";
  let panelAfter: string[][] | null = null;
  let panelSummary: TransformSummary | null = null;
  let panelBusy = false;
  let panelError = "";
  let panelRun = 0;
  let panelPreviewText: string | null = null;
  const opContext = () => ({ header: false, ext: doc.ext, title: doc.name });

  /** The whole lines the selection touches, or the whole text without a final newline. */
  function lineRange(): [number, number] {
    const whole: [number, number] =
      docLength() > 0 && docSlice(docLength() - 1, docLength()) === "\n"
        ? [0, docLength() - 1]
        : [0, docLength()];
    if (!view) return whole;
    const selection = view.state.selection.main;
    if (selection.empty) return whole;
    let end = selection.to;
    if (selection.to > selection.from && docSlice(selection.to - 1, selection.to) === "\n") end -= 1;
    const start = view.state.doc.lineAt(selection.from).from;
    const lineEnd = view.state.doc.lineAt(end).to;
    const range: [number, number] = [start, lineEnd];
    return range[1] > range[0] ? range : whole;
  }

  /** Exactly what is selected, or the whole text without a final newline. */
  function selectionRange(): [number, number] {
    if (view && !view.state.selection.main.empty) {
      return [view.state.selection.main.from, view.state.selection.main.to];
    }
    return [0, docLength() > 0 && docSlice(docLength() - 1, docLength()) === "\n" ? docLength() - 1 : docLength()];
  }

  function panelRangeFor(def: TransformDef): [number, number] {
    if (def.range === "selection") return selectionRange();
    if (def.range === "file") return [0, docLength()];
    return lineRange();
  }

  function setPanel(def: TransformDef, range: [number, number]) {
    panelDef = def;
    panelRange = range;
    panelLines = docSlice(range[0], range[1])
      .split("\n")
      .map((line) => [line]);
    panelScope = range[0] === 0 && range[1] >= docLength() - 1 ? "the whole file" : "the selected lines";
  }

  // ---- Encoding and line endings: how Save writes the file from now on ----
  let saveFormat: TextSaveFormat = {};
  $: shownDescription = description
    ? {
        encoding: saveFormat.utf8 ? "UTF-8" : description.encoding,
        lineEnding: saveFormat.lineEnding ?? description.lineEnding,
      }
    : null;

  function applySaveFormat(def: TransformDef) {
    if (!description || !def.saveFormat) return;
    const wanted = def.saveFormat;
    const now = shownDescription!;
    if ((wanted.utf8 && now.encoding === "UTF-8") || (wanted.lineEnding && now.lineEnding === wanted.lineEnding)) {
      host.notify(wanted.utf8 ? "This file is already UTF-8." : `This file already uses ${wanted.lineEnding} line endings.`);
      return;
    }
    saveFormat = { ...saveFormat, ...wanted };
    // Back to what the file has on disk: nothing left to change there.
    if (saveFormat.lineEnding === description.lineEnding) delete saveFormat.lineEnding;
    if (saveFormat.utf8 && description.encoding === "UTF-8") delete saveFormat.utf8;
    host.setSaveFormat?.(saveFormat);
    host.notify(wanted.utf8 ? "Save will write this file as UTF-8." : `Save will write ${wanted.lineEnding} line endings.`);
  }

  /** Run a Transform menu item: at once, or after its panel when it has settings. */
  export function runTransform(id: string) {
    const def = transformById(id);
    if (!def || def.kind !== "text" || loading || largeOpening || error) return;
    if (largeInfo) {
      host.notify(readOnlyMessage(largeInfo.bytes));
      return;
    }
    if (!host.transformText) {
      host.notify("Transforms are not available here yet.");
      return;
    }
    if (def.mode === "format") {
      applySaveFormat(def);
      return;
    }
    if (def.mode === "validate") {
      void validate();
      return;
    }
    const range = panelRangeFor(def);
    if (def.mode === "convert") {
      setPanel(def, [0, docLength()]);
      panelSettings = initialSettings(def, { format: firstOption(def, "format", doc.ext) ?? "" });
      void refreshPreview();
      return;
    }
    if (readOnly) {
      host.notify("Turn off Read-only to transform this file.");
      return;
    }
    if (viewMode === "formatted") exitFormattedView();
    if (needsPanel(def)) {
      setPanel(def, range);
      panelSettings = initialSettings(def);
      void refreshPreview();
    } else {
      panelRange = range;
      void applyTransform(def, initialSettings(def));
    }
  }

  /** Validate: say the file is fine, or put the caret on the first problem. */
  async function validate() {
    const format = textFormatFor(doc.ext);
    if (!format || !host.validateText) {
      host.notify("Validate is not available here yet.");
      return;
    }
    try {
      const problem = await host.validateText(docText(), format);
      const name = { json: "JSON", ndjson: "NDJSON", yaml: "YAML", xml: "XML" }[format as string] ?? format.toUpperCase();
      if (!problem) {
        host.notify(`Valid ${name}.`);
        return;
      }
      host.notify(`Not valid ${name}. Line ${problem.line}, column ${problem.column}: ${problem.message}.`);
      goTo(problem.line, problem.column);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The file could not be checked."));
    }
  }

  /** Put the caret at a 1-based line and column and bring it into view. */
  function goTo(line: number, column: number) {
    const targetView = activeView();
    if (!targetView) return;
    const target = targetView.state.doc.line(Math.max(1, Math.min(line, targetView.state.doc.lines)));
    const at = Math.min(target.from + Math.max(0, column - 1), target.to);
    targetView.dispatch({
      selection: { anchor: at },
      effects: EditorView.scrollIntoView(at, { y: "center" }),
    });
    targetView.focus();
    updateCaret(targetView.state);
  }

  /** The new file's name: this file's name with the target's extension. */
  function convertedName(format: string): string {
    const extension = Object.values(TEXT_CONVERSIONS).flat().find((item) => item?.[0] === format)?.[2] ?? format;
    const stem = doc.name.includes(".") ? doc.name.slice(0, doc.name.lastIndexOf(".")) : doc.name;
    return `${stem}.${extension}`;
  }

  async function refreshConvertPreview() {
    const run = (panelRun += 1);
    const from = textFormatFor(doc.ext);
    const to = String(panelSettings.format ?? "");
    panelError = "";
    panelPreviewText = null;
    if (!from || !to || to === "pdf" || !host.convertTextPreview) return;
    panelBusy = true;
    try {
      const preview = await host.convertTextPreview(docText(), from, to as TextTarget, doc.name);
      if (run === panelRun) panelPreviewText = preview;
    } catch (err) {
      if (run === panelRun) panelError = err instanceof Error ? err.message : String(err);
    } finally {
      if (run === panelRun) panelBusy = false;
    }
  }

  async function runConvert() {
    const from = textFormatFor(doc.ext);
    const to = String(panelSettings.format ?? "") as TextTarget;
    if (!from || !to || !host.convertText) return;
    panelBusy = true;
    try {
      const done = await host.convertText({ text: docText(), from, to, name: convertedName(to), title: doc.name });
      if (done !== false) panelDef = null;
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The file could not be converted."));
    } finally {
      panelBusy = false;
    }
  }

  async function refreshPreview() {
    if (panelDef?.mode === "convert") return refreshConvertPreview();
    if (!panelDef || !host.transformText) return;
    const run = (panelRun += 1);
    panelBusy = true;
    panelError = "";
    panelSummary = null;
    try {
      const result = await host.transformText(
        docSlice(panelRange[0], panelRange[1]),
        panelDef.op!(panelSettings, opContext()) as TextOp,
      );
      if (run !== panelRun) return;
      panelAfter = result.text.split("\n").map((line) => [line]);
      panelSummary = result.summary;
    } catch (err) {
      if (run === panelRun) panelError = err instanceof Error ? err.message : String(err);
    } finally {
      if (run === panelRun) panelBusy = false;
    }
  }

  async function applyTransform(def: TransformDef, settings: TransformSettings) {
    if (!host.transformText) return;
    const [start, end] = panelRange;
    panelBusy = true;
    try {
      const result = await host.transformText(docSlice(start, end), def.op!(settings, opContext()) as TextOp);
      if (result.summary.changed === 0) {
        host.notify(`${result.summary.message}.`);
        return;
      }
      if (view) {
        view.dispatch({
          changes: { from: start, to: end, insert: result.text },
          selection: { anchor: start + result.text.length },
        });
        view.focus();
      }
      panelDef = null;
      host.notify(`${result.summary.message}.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The transform could not run."));
    } finally {
      panelBusy = false;
    }
  }

  // ---- Find and Replace ----

  /** Find… (⌘F), or Find and Replace… (⌥⌘F) with `replace`. */
  export async function find(replace = false) {
    if (largeInfo) {
      await largeView?.find();
      return;
    }
    if (viewMode === "tree") {
      await treeView?.focusFilter();
      return;
    }
    findOpen = true;
    if (replace && !effectiveReadOnly) replaceOpen = true;
    const target = activeView();
    if (target) {
      const selection = target.state.selection.main;
      const length = selection.to - selection.from;
      if (length > 0 && length <= 10_000) {
        const selected = target.state.sliceDoc(selection.from, selection.to);
        if (!selected.includes("\n")) query = selected;
      }
    }
    await tick();
    queueFind();
    await findBar?.focus();
  }

  function closeFind() {
    findOpen = false;
    replaceOpen = false;
    matches = [];
    current = -1;
    patternError = "";
    applyHighlights();
    activeView()?.focus();
  }

  function queueFind() {
    clearTimeout(findTimer);
    findTimer = setTimeout(recomputeMatches, 120);
  }

  function recomputeMatches() {
    const target = activeView();
    if (!target) return;
    patternError = "";
    if (!findOpen || !query) {
      matches = [];
      current = -1;
      applyHighlights();
      return;
    }
    if (useRegex) {
      const pattern = findPattern(query, matchCase);
      if (pattern instanceof Error) {
        patternError = pattern.message;
        matches = [];
        current = -1;
        applyHighlights();
        return;
      }
    }
    const found: Match[] = [];
    try {
      if (useRegex) {
        const cursor = new RegExpCursor(target.state.doc, query, { ignoreCase: !matchCase });
        cursor.next();
        while (!cursor.done && found.length < FIND_LIMIT) {
          const { from, to } = cursor.value;
          if (to > from) found.push({ from, to });
          cursor.next();
        }
      } else {
        const cursor = new SearchCursor(
          target.state.doc,
          query,
          0,
          undefined,
          matchCase ? undefined : (value) => value.toLowerCase(),
        );
        cursor.next();
        while (!cursor.done && found.length < FIND_LIMIT) {
          const { from, to } = cursor.value;
          if (to > from) found.push({ from, to });
          cursor.next();
        }
      }
    } catch (err) {
      patternError = err instanceof Error ? err.message : String(err);
    }
    matches = found;
    if (current >= matches.length) current = matches.length ? 0 : -1;
    applyHighlights();
  }

  function applyHighlights() {
    const target = activeView();
    if (!target) return;
    target.dispatch({ effects: matchEffect.of({ matches: findOpen ? matches : [], active: current }) });
  }

  function reveal(match: Match) {
    const target = activeView();
    if (!target) return;
    target.dispatch({
      selection: { anchor: match.from, head: match.to },
      effects: EditorView.scrollIntoView(match.from, { y: "center" }),
    });
    applyHighlights();
  }

  function stepFind(delta: 1 | -1) {
    if (!matches.length) return;
    current =
      current < 0
        ? delta > 0
          ? 0
          : matches.length - 1
        : (current + delta + matches.length) % matches.length;
    reveal(matches[current]);
  }

  /** What a match is replaced with: with a pattern, `$1` and the like refer to its groups. */
  function replacementFor(match: Match): string {
    if (!useRegex || !view) return replacement;
    const one = new RegExp(query, matchCase ? "u" : "iu");
    return view.state.sliceDoc(match.from, match.to).replace(one, replacement);
  }

  function replaceOne() {
    if (!view || !matches.length) return;
    const index = current < 0 ? 0 : current;
    const match = matches[index];
    view.dispatch({ changes: { from: match.from, to: match.to, insert: replacementFor(match) } });
    recomputeMatches();
    if (matches.length) {
      current = Math.min(index, matches.length - 1);
      reveal(matches[current]);
    }
    findBar?.focusQuery();
  }

  function replaceAll() {
    if (!view || !matches.length) return;
    const count = matches.length;
    const changes = matches.map((match) => ({
      from: match.from,
      to: match.to,
      insert: replacementFor(match),
    }));
    view.dispatch({ changes });
    recomputeMatches();
    current = matches.length ? 0 : -1;
    host.notify(`Replaced ${count} ${count === 1 ? "match" : "matches"}.`);
    if (matches.length) reveal(matches[0]);
    findBar?.focusQuery();
  }

  $: if (current >= matches.length) current = matches.length ? 0 : -1;

  // ---- The edit menu ----

  function replaceRange(from: number, to: number, value: string) {
    if (!view) return;
    view.dispatch({ changes: { from, to, insert: value } });
  }

  async function copySelection(cut: boolean) {
    const target = activeView();
    if (!target) return;
    const selection = target.state.selection.main;
    const value = target.state.sliceDoc(selection.from, selection.to);
    if (!value) return;
    try {
      if (host.copyText) await host.copyText(value);
      else await navigator.clipboard.writeText(value);
      if (cut && !effectiveReadOnly && target === view) replaceRange(selection.from, selection.to, "");
    } catch {
      host.notify("The clipboard isn't available here. Use ⌘C instead.");
    }
  }

  async function paste() {
    if (!view || effectiveReadOnly) return;
    const selection = view.state.selection.main;
    try {
      const value = await navigator.clipboard.readText();
      replaceRange(selection.from, selection.to, value);
    } catch {
      host.notify("The clipboard isn't available here. Use ⌘V instead.");
    }
  }

  function historyStep(kind: "undo" | "redo") {
    if (!view || effectiveReadOnly) return;
    if (kind === "undo") undoCommand(view);
    else redoCommand(view);
    view.focus();
  }

  function transformRows(ids: string[]): WorkspaceMenuItem[] {
    return ids.flatMap((id): WorkspaceMenuItem[] => {
      if (id === "-") return [{ separator: true }];
      const def = transformById(id);
      return def ? [{ label: def.label, action: () => runTransform(id) }] : [];
    });
  }

  function openEditorMenu(x: number, y: number) {
    if (!host.showMenu) return;
    const show = host.showMenu;
    const target = activeView();
    const hasSelection = Boolean(target && !target.state.selection.main.empty);
    // A submenu row (docs/VISUAL_AUDIT.md 2.11): a menu with submenus opens `items`; a host
    // without them runs `action`, which reopens the menu in place with the child rows.
    const submenu = (label: string, children: WorkspaceMenuItem[]): WorkspaceMenuItem => ({
      label,
      items: children,
      action: () => show(x, y, children),
    });
    const items: WorkspaceMenuItem[] = [
      ...(!effectiveReadOnly
        ? [
            { label: "Undo", icon: "undo", shortcut: "⌘Z", action: () => historyStep("undo") },
            { label: "Redo", icon: "redo", shortcut: "⇧⌘Z", action: () => historyStep("redo") },
            { separator: true },
            { label: "Cut", icon: "cut", shortcut: "⌘X", disabled: !hasSelection, action: () => void copySelection(true) },
          ]
        : []),
      { label: "Copy", icon: "copy", shortcut: "⌘C", disabled: !hasSelection, action: () => void copySelection(false) },
      { label: ACTIONS.copyAllText, icon: "copy", shortcut: "⇧⌘C", disabled: !docLength(), action: () => void copyAll() },
      ...(formattable && host.transformText
        ? [
            ...(viewMode === "formatted"
              ? [{ label: "Copy Raw Text", action: () => void writeClipboard(docText(), `Copied raw ${doc.name}.`) }]
              : [{ label: "Copy Formatted", action: () => void copyFormattedVariant("pretty") }]),
            { label: "Copy Minified", action: () => void copyFormattedVariant("minified") },
          ]
        : []),
      ...(!effectiveReadOnly
        ? [{ label: "Paste", icon: "clipboard-text", shortcut: "⌘V", action: () => void paste() }]
        : []),
      {
        label: "Select All",
        shortcut: "⌘A",
        action: () => {
          if (!target) return;
          target.dispatch({ selection: { anchor: 0, head: target.state.doc.length } });
          target.focus();
        },
      },
      { separator: true },
      { label: "Find…", icon: "search", shortcut: "⌘F", action: () => void find() },
      ...(!effectiveReadOnly
        ? [{ label: "Find and Replace…", shortcut: "⌥⌘F", action: () => void find(true) }]
        : []),
    ];
    if (hasSelection && host.transformText && !effectiveReadOnly) {
      // The selected text: change its case, sort its lines, encode or decode it. Transform
      // rows carry no icon: the wand marks the Transform menu, not its items (2.11 R3).
      items.push(
        { separator: true },
        submenu("Change Case", transformRows(["upper-case", "lower-case", "title-case"])),
        ...transformRows(["sort-lines"]),
        submenu("Encode and Decode", transformRows(["base64-encode", "base64-decode", "-", "url-encode", "url-decode"])),
      );
    }
    show(x, y, items);
  }

  // ---- Markdown preview ----

  function queuePreviewFromEditor() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      if (!view || !host.markdownHtml) return;
      const run = (previewRun += 1);
      const html = await host.markdownHtml(view.state.doc.toString()).catch(() => "");
      if (run === previewRun) previewHtml = html;
    }, previewHtml ? 200 : 0);
  }

  function onPreviewMode(event: Event) {
    previewMode = (event.currentTarget as HTMLSelectElement).value as "off" | "side" | "only";
    try {
      localStorage.setItem(MARKDOWN_PREVIEW_KEY, previewMode);
    } catch {
      // Ignore storage errors.
    }
    if (previewMode === "off") previewHtml = "";
    else queuePreviewFromEditor();
    void tick().then(() => view?.requestMeasure());
  }

  /** External links open in the system browser; anchor links jump inside the preview. */
  function previewClick(event: MouseEvent) {
    const link = (event.target as HTMLElement | null)?.closest("a");
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href")?.trim() ?? "";
    if (!href) return;
    if (href.startsWith("#")) {
      const container = event.currentTarget as HTMLElement;
      const slug = decodeURIComponent(href.slice(1)).toLowerCase();
      const target =
        container.querySelector<HTMLElement>(`[id="${CSS.escape(slug)}"]`) ??
        [...container.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")].find(
          (heading) =>
            (heading.textContent ?? "")
              .trim()
              .toLowerCase()
              .replace(/[^\w\s-]/g, "")
              .replace(/\s+/g, "-") === slug,
        );
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (/^(https?:|mailto:)/i.test(href) && host.openUrl) {
      void host.openUrl(href).catch(() => host.notify("That link could not be opened."));
    }
  }

  /** Add a quiet Copy button to every fenced code block in Markdown preview. */
  function enhancePreview(node: HTMLElement, _html: string) {
    function wire() {
      for (const pre of node.querySelectorAll("pre")) {
        if (pre.querySelector(".md-code-copy")) continue;
        const codeEl = pre.querySelector("code");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "md-code-copy";
        button.textContent = "Copy";
        button.title = "Copy code block";
        button.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const content = codeEl?.textContent ?? pre.textContent ?? "";
          void writeClipboard(content, "Copied code block.").then(() => {
            button.textContent = "Copied";
            setTimeout(() => {
              if (button.isConnected) button.textContent = "Copy";
            }, 1500);
          });
        });
        pre.appendChild(button);
      }
    }
    wire();
    return {
      update() {
        wire();
      },
    };
  }

  function openPreviewMenu(event: MouseEvent) {
    if (!host.showMenu) return;
    event.preventDefault();
    const selected = window.getSelection()?.toString() ?? "";
    const items: WorkspaceMenuItem[] = [
      ...(selected
        ? [{ label: "Copy", icon: "copy", shortcut: "⌘C", action: () => void writeClipboard(selected, "Copied.") }]
        : []),
      { label: ACTIONS.copyAllText, icon: "copy", shortcut: "⇧⌘C", action: () => void copyAll() },
      { label: "Copy Rendered HTML", action: () => void writeClipboard(previewHtml, "Copied HTML.") },
    ];
    host.showMenu(event.clientX, event.clientY, items);
  }

  // ---- Layout toggles ----

  function applyLayout() {
    view?.dispatch({
      effects: [
        wrapCompartment.reconfigure(wrapExtensions()),
        gutterCompartment.reconfigure(gutterExtensions()),
      ],
    });
    formattedView?.dispatch({
      effects: [
        formattedWrapCompartment.reconfigure(wrapExtensions()),
        formattedGutterCompartment.reconfigure(gutterExtensions()),
      ],
    });
    void tick().then(() => {
      view?.requestMeasure();
      formattedView?.requestMeasure();
    });
  }

  function onWrapChange(event: Event) {
    wrap = (event.currentTarget as HTMLInputElement).checked;
    applyLayout();
  }

  function onLineNumbersChange(event: Event) {
    lineNumbersOn = (event.currentTarget as HTMLInputElement).checked;
    applyLayout();
  }

  // ---- Large read-only text ----

  /** A host error as a message: Tauri rejects with a string, the web with an Error. */
  function messageOf(err: unknown, fallback: string): string {
    if (typeof err === "string" && err.trim()) return err;
    if (err instanceof Error && err.message) return err.message;
    return fallback;
  }

  async function openLargeDocument() {
    if (!host.openLarge) return;
    error = "";
    largeOpening = true;
    openProgress = { done: 0, label: "Reading the file" };
    const controller = new AbortController();
    openController = controller;
    try {
      const info = await host.openLarge({
        signal: controller.signal,
        onProgress: (progress) => {
          if (!controller.signal.aborted) openProgress = progress;
        },
      });
      largeInfo = info;
      description = { encoding: info.encoding, lineEnding: info.lineEnding };
    } catch (err) {
      error = isJobCancelled(err)
        ? cancelledMessage()
        : messageOf(err, "This file could not be read.");
    } finally {
      largeOpening = false;
      if (openController === controller) openController = null;
    }
  }

  async function loadDocument() {
    loading = true;
    error = "";
    largeEligible = false;
    try {
      const [original, working] = await Promise.all([host.readText(), host.loadWorking()]);
      text = (working ?? original).replace(/\r\n?/g, "\n");
      description = (await host.describeText?.().catch(() => null)) ?? null;
      loading = false;
      await tick();
      mountEditor(text);
      if ((structuredFormat === "json" || structuredFormat === "xml") && host.transformText && looksMinified(text, structuredFormat)) {
        void enterFormattedView(true);
      }
    } catch (err) {
      const message = messageOf(err, "This file could not be read.");
      if (host.openLarge && isTooLargeForEditing(message)) {
        largeEligible = true;
        loading = false;
        await openLargeDocument();
        return;
      }
      error = message;
      loading = false;
    }
  }

  onMount(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushSave();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flushSave);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flushSave);
    };
  });

  onMount(() => {
    void loadDocument();
  });

  onDestroy(() => {
    clearTimeout(timer);
    clearTimeout(noteTimer);
    clearTimeout(countTimer);
    clearTimeout(selectionTimer);
    clearTimeout(previewTimer);
    clearTimeout(findTimer);
    clearTimeout(copiedTimer);
    clearTimeout(validateTimer);
    openController?.abort();
    formattedView?.destroy();
    formattedView = undefined;
    view?.destroy();
    view = undefined;
    if (largeInfo) void host.closeLarge?.().catch(() => undefined);
  });
</script>

<div class="desk-text-shell" style:--text-zoom={zoom}>
<div class="desk-text">
  {#if !loading && !largeOpening && !largeInfo && !error}
    <div class="desk-workspace-tools">
      <label class="toggle">
        <input type="checkbox" bind:checked={wrap} onchange={onWrapChange} /> Wrap lines
      </label>
      <label class="toggle">
        <input type="checkbox" bind:checked={lineNumbersOn} onchange={onLineNumbersChange} /> Line numbers
      </label>
      {#if viewMode === "raw"}
        <label class="toggle" title="Lock editing (⌘E)">
          <input type="checkbox" checked={readOnly} onchange={(event) => setReadOnly((event.currentTarget as HTMLInputElement).checked)} /> Read-only
        </label>
      {/if}
      {#if !showFooter && validation.state === "valid"}
        <span class="status-valid">{`Valid ${formatName}`}</span>
      {:else if !showFooter && validation.state === "invalid" && validation.problem}
        <button type="button" class="statusbar-btn status-invalid" title={validation.problem.message} onclick={jumpToProblem}>Invalid {formatName} (Line {validation.problem.line})</button>
      {/if}
      {#if goOpen}
        <div class="goto">
          <label>
            <span>Line</span>
            <input
              bind:this={goInput}
              bind:value={goValue}
              type="number"
              min="1"
              max={lineCount}
              aria-label="Line number"
              onkeydown={goKeydown}
            />
          </label>
          <button type="button" class="btn-tool" onclick={submitGoToLine}>Go</button>
          <button type="button" class="btn-tool" aria-label="Close Go to Line" onclick={() => { goOpen = false; activeView()?.focus(); }}>×</button>
        </div>
      {/if}
      <span class="tools-end">
        {#if formattable && host.transformText}
          <span class="seg-group" role="group" aria-label="View mode">
            <button type="button" class:active={viewMode === "raw"} aria-pressed={viewMode === "raw"} onclick={exitFormattedView}>Raw</button>
            <button type="button" class:active={viewMode === "formatted"} aria-pressed={viewMode === "formatted"} onclick={() => void enterFormattedView(false)}>Formatted</button>
            <button type="button" class:active={viewMode === "tree"} aria-pressed={viewMode === "tree"} onclick={enterTreeView}>Tree</button>
          </span>
        {/if}
        {#if markdown && host.markdownHtml}
          <!-- Each option names the preview itself, so the select reads on its own at every width. -->
          <select bind:value={previewMode} onchange={onPreviewMode} aria-label="Markdown preview">
            <option value="off">No preview</option>
            <option value="side">Preview side by side</option>
            <option value="only">Preview only</option>
          </select>
        {/if}
        <button type="button" class="btn-tool" title={`${ACTIONS.copyAllText} (⇧⌘C)`} onclick={() => void copyAll()} disabled={!hasText}>
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={copied ? "#i-check" : "#i-copy"}></use></svg><span class="ws-label">{copied ? "Copied" : ACTIONS.copyAllText}</span>
        </button>
        <button type="button" class="btn-tool" title="⌥⌘G" onclick={() => void goToLine()}>{ACTIONS.goToLine}</button>
        <button type="button" class="btn-tool" title="⌘F" onclick={() => void find()}>Find…</button>
      </span>
    </div>

    {#if viewMode === "formatted"}
      <div class="formatted-banner" role="status">
        <span>{formattedAuto ? "Formatted for reading — original minified file is unchanged." : "Formatted for reading — the file on disk is unchanged."}</span>
        {#if formattedText && formattedText !== docText()}
          <button type="button" class="btn-tool" onclick={applyFormattedToFile}>Apply to File</button>
        {/if}
      </div>
    {/if}

    {#if findOpen}
      <FindBar
        bind:this={findBar}
        bind:query
        bind:matchCase
        bind:useRegex
        bind:replaceOpen
        bind:replacement
        current={current}
        total={matches.length}
        error={patternError ? "Not a valid pattern" : ""}
        errorDetail={patternError}
        caseOption
        regexOption
        replaceOption={!effectiveReadOnly}
        onStep={stepFind}
        onClose={closeFind}
        onQueryChange={() => { current = -1; queueFind(); }}
        onReplace={replaceOne}
        onReplaceAll={replaceAll}
      />
    {/if}
  {/if}

  {#if loading}
    <p class="desk-empty">Reading the file…</p>
  {:else if largeOpening}
    <div class="large-opening">
      <p class="desk-empty">Reading the file…</p>
      <JobStatus
        label={openProgress.label}
        done={openProgress.done}
        total={openProgress.total}
        active
        onCancel={() => openController?.abort()}
      />
    </div>
  {:else if error}
    <p class="desk-empty">{error}</p>
    {#if largeEligible && host.openLarge}
      <p class="desk-empty"><button type="button" class="btn-tool" onclick={() => void openLargeDocument()}>Try Again</button></p>
    {/if}
  {:else if largeInfo}
    <LargeTextView bind:this={largeView} {doc} {host} info={largeInfo} {showFooter} {zoom} />
  {:else}
    <div class="editor-row">
    <div class="editor-frame" class:mono={code} class:nowrap={!wrap} class:hidden={previewMode === "only" || viewMode !== "raw"}>
      <div class="editor-host" bind:this={editorHost}></div>
    </div>
    {#if viewMode === "formatted"}
      <div class="editor-frame mono" class:nowrap={!wrap}>
        <div class="editor-host" bind:this={formattedHost}></div>
      </div>
    {:else if viewMode === "tree" && (structuredFormat === "json" || structuredFormat === "xml")}
      <StructuredTreeView
        bind:this={treeView}
        text={treeSource}
        format={structuredFormat}
        onCopy={(value, message) => void writeClipboard(value, message)}
        onOpenUrl={host.openUrl ? (url) => void host.openUrl?.(url) : undefined}
        onShowMenu={host.showMenu}
      />
    {/if}
    {#if markdown && previewMode !== "off"}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
      <article class="md-preview" aria-label="Preview" onclick={previewClick} oncontextmenu={openPreviewMenu} use:enhancePreview={previewHtml}>{@html previewHtml}</article>
    {/if}
    </div>
  {/if}
</div>
{#if panelDef}
  <!-- Below 960px the panel overlays the editor; a click on the scrim closes it (2.3). -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="ws-scrim" role="presentation" onclick={() => { panelDef = null; view?.focus(); }}></div>
  <TransformPanel
    def={panelDef}
    settings={panelSettings}
    before={panelLines}
    after={panelAfter}
    summary={panelSummary}
    busy={panelBusy}
    error={panelError}
    scope={panelDef.mode === "convert" ? "" : panelScope}
    ext={doc.ext}
    previewText={panelPreviewText}
    onChange={(next) => { panelSettings = next; void refreshPreview(); }}
    onRun={() => panelDef && void (panelDef.mode === "convert" ? runConvert() : applyTransform(panelDef, panelSettings))}
    onClose={() => { panelDef = null; view?.focus(); }}
  />
{/if}
</div>

{#if showFooter && !largeInfo}
<!-- File facts on the left, live state on the right (docs/VISUAL_AUDIT.md 2.6). At narrow
     widths the ws-foot-opt cells drop, leaving encoding, words and the caret (2.3). -->
<footer class="desk-window-footer statusbar">
  <span class="statusbar-cell ws-foot-opt">{doc.ext ? doc.ext.toUpperCase() : "TEXT"}</span>
  {#if shownDescription}<span class="statusbar-cell" title={Object.keys(saveFormat).length ? "Save changes the file to this encoding and these line endings" : "Save keeps this encoding and these line endings"}>{shownDescription.encoding} · {shownDescription.lineEnding}{Object.keys(saveFormat).length ? " (on Save)" : ""}</span>{/if}
  {#if validation.state === "valid"}
    <span class="statusbar-cell status-valid">Valid {formatName}</span>
  {:else if validation.state === "invalid" && validation.problem}
    <button type="button" class="statusbar-cell statusbar-btn status-invalid" title={validation.problem.message} onclick={jumpToProblem}>Invalid {formatName} (Line {validation.problem.line})</button>
  {/if}
  {#if effectiveReadOnly}
    <span class="statusbar-cell ws-foot-opt">{viewMode === "formatted" ? "Formatted" : viewMode === "tree" ? "Tree" : "Read-only"}</span>
  {/if}
  <span class="statusbar-end">
    {#if selectedCounts}
      <span class="statusbar-cell">Selected: {formatNumber(selectedCounts.words)} {selectedCounts.words === 1 ? "word" : "words"}, {formatNumber(selectedCounts.characters)} {selectedCounts.characters === 1 ? "character" : "characters"}</span>
    {:else if selectedLength}
      <span class="statusbar-cell">Selected: {formatNumber(selectedLength)} {selectedLength === 1 ? "character" : "characters"}</span>
    {/if}
    <span class="statusbar-cell ws-foot-opt">{formatNumber(lineCount)} {lineCount === 1 ? "line" : "lines"}</span>
    <span class="statusbar-cell" class:ws-foot-opt={!!selectedCounts}>{formatNumber(counts.words)} {counts.words === 1 ? "word" : "words"}</span>
    <span class="statusbar-cell ws-foot-opt">{formatNumber(counts.characters)} {counts.characters === 1 ? "character" : "characters"}</span>
    <button type="button" class="statusbar-cell statusbar-btn" title={ACTIONS.goToLine} onclick={() => void goToLine()}>Line {caret.line}, column {caret.column}</button>
  </span>
</footer>
{/if}

<style>
  .desk-text-shell { position: relative; flex: 1; min-height: 0; display: flex; }
  .desk-text {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 12px 16px 0;
    background: var(--bg-canvas);
  }
  /* One row at every width (2.3): nothing here wraps. */
  .desk-workspace-tools {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 12px;
    flex: none;
    min-width: 0;
    margin-bottom: 8px;
    color: var(--text-secondary);
    font-size: var(--text-xs);
    white-space: nowrap;
  }
  .tools-end { margin-left: auto; display: flex; align-items: center; gap: 8px; }
  .toggle { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
  .goto { display: flex; align-items: center; gap: 6px; }
  .goto label { display: inline-flex; align-items: center; gap: 6px; }
  .goto input {
    width: 84px;
    height: var(--control-sm);
    padding: 0 6px;
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-variant-numeric: tabular-nums;
  }
  .statusbar-btn {
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    padding: 0 4px;
    border-radius: var(--radius-control);
  }
  .statusbar-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
  .status-valid { color: var(--status-success); }
  .status-invalid { color: var(--status-danger); font-weight: 500; }
  .formatted-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex: none;
    margin: 0 0 8px;
    padding: 4px 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-size: var(--text-xs);
  }
  .desk-workspace-tools select {
    height: var(--control-sm);
    padding: 0 6px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-xs);
  }
  .editor-row { flex: 1; min-height: 0; display: flex; gap: 12px; }
  .editor-frame.hidden { display: none; }
  .md-preview {
    flex: 1;
    min-width: 0;
    margin-bottom: 16px;
    padding: 16px 24px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
    color: var(--text-primary);
    overflow: auto;
    font: 400 calc(var(--text-sm) * var(--text-zoom, 1))/1.6 var(--font-ui);
  }
  .md-preview :global(h1), .md-preview :global(h2), .md-preview :global(h3) { line-height: 1.25; margin: 1.2em 0 0.5em; }
  .md-preview :global(:first-child) { margin-top: 0; }
  .md-preview :global(pre) { position: relative; padding: 10px 56px 10px 12px; border-radius: var(--radius-control); background: var(--bg-subtle); overflow: auto; }
  .md-preview :global(.md-code-copy) {
    position: absolute;
    top: 6px;
    right: 6px;
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-secondary);
    font: 500 var(--text-2xs) var(--font-ui);
    cursor: pointer;
  }
  .md-preview :global(.md-code-copy:hover) { background: var(--bg-hover); color: var(--text-primary); }
  .md-preview :global(code) { font: calc(var(--text-xs) * var(--text-zoom, 1))/1.5 var(--font-mono); }
  .md-preview :global(blockquote) { margin: 0; padding-left: 12px; border-left: 3px solid var(--border-subtle); color: var(--text-secondary); }
  .md-preview :global(table) { border-collapse: collapse; }
  .md-preview :global(th), .md-preview :global(td) { padding: 4px 8px; border: 1px solid var(--border-subtle); }
  .md-preview :global(img) { max-width: 100%; }
  .md-preview :global(a) { color: var(--action-primary); }
  .editor-frame {
    flex: 1;
    min-height: 0;
    display: flex;
    margin-bottom: 16px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
    overflow: hidden;
    --editor-font: 400 var(--text-sm)/1.65 var(--font-ui);
  }
  .editor-frame.mono { --editor-font: 400 var(--text-sm)/1.6 var(--font-mono); }
  .editor-frame:focus-within { outline: 1px solid var(--focus-ring); outline-offset: -1px; }
  .editor-host { flex: 1; min-width: 0; min-height: 0; display: flex; }
  .editor-host :global(.cm-editor) { flex: 1; min-width: 0; }
  .editor-host :global(.cm-find-match) {
    border-radius: var(--radius-inline);
    background: var(--highlight-match);
  }
  .editor-host :global(.cm-find-active) {
    border-radius: var(--radius-inline);
    background: var(--highlight-match-active);
  }
  .large-opening { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  .desk-empty { padding: 16px; color: var(--text-secondary); font-size: var(--text-sm); }
  @container workspace (max-width: 600px) {
    .desk-text { padding: 8px 12px 0; }
    /* Side by side has no room for two columns at this width: the preview goes under the text. */
    .editor-row { flex-direction: column; gap: 0; }
    .md-preview { min-height: 0; }
    /* The tool row scrolls rather than wraps if it still can't fit. */
    .desk-workspace-tools { overflow-x: auto; scrollbar-width: none; padding: 2px; margin: -2px -2px 6px; }
    .editor-frame, .md-preview { margin-bottom: 12px; }
  }
</style>
