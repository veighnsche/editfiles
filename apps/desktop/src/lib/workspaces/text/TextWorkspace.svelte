<script lang="ts">
  // Plain-text editor: Find and Replace, the shared edit menu, monospace and line numbers for
  // code and data files, and a status bar with the file's encoding and line endings.
  import { onMount, tick } from "svelte";
  import type { TextDoc, TextHost, WorkspaceMenuItem } from "../contracts";
  import { copyName } from "../../vocabulary";
  import { countText, findAll, findPattern, isCodeExt, type TextDescription } from "./textFormat";
  import TransformPanel from "../TransformPanel.svelte";
  import {
    TEXT_CONVERSIONS,
    firstOption,
    initialSettings,
    needsPanel,
    textFormatFor,
    transformById,
    type TextOp,
    type TextTarget,
    type TextSaveFormat,
    type TransformDef,
    type TransformSettings,
    type TransformSummary,
  } from "../transforms";

  export let doc: TextDoc;
  export let host: TextHost;
  export let showFooter = true;

  let text = "";
  let loading = true;
  let error = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let editor: HTMLTextAreaElement | undefined;
  let mirror: HTMLDivElement | undefined;
  let gutter: HTMLDivElement | undefined;
  let findInput: HTMLInputElement | undefined;
  let description: TextDescription | null = null;

  const code = isCodeExt(doc.ext);
  let wrap = !code;
  let lineNumbers = code;
  let caret = { line: 1, column: 1 };

  // ---- Markdown preview: beside the text, or instead of it ----
  const markdown = textFormatFor(doc.ext) === "markdown";
  let previewMode: "off" | "side" | "only" = "off";
  let previewHtml = "";
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let previewRun = 0;
  $: if (markdown && previewMode !== "off") queuePreview(text);

  function queuePreview(value: string) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      if (!host.markdownHtml) return;
      const run = (previewRun += 1);
      const html = await host.markdownHtml(value).catch(() => "");
      if (run === previewRun) previewHtml = html;
    }, previewHtml ? 200 : 0);
  }

  /** Links in the preview don't navigate this window away. */
  function previewClick(event: MouseEvent) {
    if ((event.target as HTMLElement | null)?.closest("a")) event.preventDefault();
  }

  // ---- Find and Replace ----
  let findOpen = false;
  let replaceOpen = false;
  let query = "";
  let replacement = "";
  let matchCase = false;
  let useRegex = false;
  let current = -1;

  $: pattern = findOpen && useRegex ? findPattern(query, matchCase) : null;
  $: patternError = pattern instanceof Error ? pattern.message : "";
  $: matches = !findOpen ? [] : useRegex ? (pattern instanceof RegExp ? findAll(text, pattern, matchCase) : []) : findAll(text, query, matchCase);
  $: if (current >= matches.length) current = matches.length ? 0 : -1;
  $: lineCount = text ? text.split("\n").length : 1;
  $: showGutter = lineNumbers && !wrap;
  $: segments = buildSegments(text, matches, current);
  $: if (mirror) void tick().then(() => syncScroll());

  function buildSegments(value: string, found: Array<[number, number]>, active: number) {
    const parts: Array<{ text: string; mark: "" | "match" | "active" }> = [];
    let at = 0;
    found.forEach(([start, end], index) => {
      if (start > at) parts.push({ text: value.slice(at, start), mark: "" });
      parts.push({ text: value.slice(start, end), mark: index === active ? "active" : "match" });
      at = end;
    });
    // A trailing newline needs a character after it to keep the mirror's height.
    parts.push({ text: value.slice(at) + " ", mark: "" });
    return parts;
  }

  /** Find… (⌘F), or Find and Replace… (⌥⌘F) with `replace`. */
  export async function find(replace = false) {
    findOpen = true;
    if (replace) replaceOpen = true;
    if (editor && editor.selectionStart !== editor.selectionEnd) {
      const selected = text.slice(editor.selectionStart, editor.selectionEnd);
      if (!selected.includes("\n")) query = selected;
    }
    await tick();
    findInput?.focus();
    findInput?.select();
  }

  function closeFind() {
    findOpen = false;
    replaceOpen = false;
    if (current >= 0 && matches[current] && editor) {
      editor.focus();
      editor.setSelectionRange(matches[current][0], matches[current][1]);
    } else editor?.focus();
  }

  function scrollToOffset(offset: number) {
    if (!editor) return;
    const line = text.slice(0, offset).split("\n").length - 1;
    const lineHeight = parseFloat(getComputedStyle(editor).lineHeight) || 20;
    const top = line * lineHeight;
    if (wrap) {
      // Wrapped lines: let the browser place the caret, then restore focus to Find.
      const active = document.activeElement as HTMLElement | null;
      editor.focus();
      editor.setSelectionRange(offset, offset);
      active?.focus();
      return;
    }
    if (top < editor.scrollTop || top > editor.scrollTop + editor.clientHeight - lineHeight * 2) {
      const area = editor;
      area.scrollTop = Math.max(0, top - area.clientHeight / 3);
    }
  }

  function stepFind(delta: 1 | -1) {
    if (!matches.length) return;
    current = current < 0 ? (delta > 0 ? 0 : matches.length - 1) : (current + delta + matches.length) % matches.length;
    const [start, end] = matches[current];
    editor?.setSelectionRange(start, end);
    scrollToOffset(start);
  }

  /** Replace through the editor, so each replacement is one Undo step. */
  function insertAt(start: number, end: number, value: string) {
    if (!editor) return;
    editor.focus();
    editor.setSelectionRange(start, end);
    if (!document.execCommand("insertText", false, value)) {
      editor.setRangeText(value, start, end, "end");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  /** What a match is replaced with: with a pattern, `$1` and the like refer to its groups. */
  function replacementFor(start: number, end: number): string {
    if (!(pattern instanceof RegExp)) return replacement;
    const one = new RegExp(pattern.source, pattern.flags.replace("g", ""));
    return text.slice(start, end).replace(one, replacement);
  }

  async function replaceOne() {
    if (!matches.length) return;
    const index = current < 0 ? 0 : current;
    const [start, end] = matches[index];
    insertAt(start, end, replacementFor(start, end));
    await tick();
    current = Math.min(index, matches.length - 1);
    if (matches.length) {
      editor?.setSelectionRange(matches[current][0], matches[current][1]);
      scrollToOffset(matches[current][0]);
    }
    findInput?.focus();
  }

  async function replaceAll() {
    if (!matches.length) return;
    const count = matches.length;
    let next = "";
    let at = 0;
    for (const [start, end] of matches) {
      next += text.slice(at, start) + replacementFor(start, end);
      at = end;
    }
    next += text.slice(at);
    insertAt(0, text.length, next);
    await tick();
    host.notify(`Replaced ${count} ${count === 1 ? "match" : "matches"}.`);
    findInput?.focus();
  }

  function findKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      stepFind(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeFind();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "g") {
      event.preventDefault();
      stepFind(event.shiftKey ? -1 : 1);
    }
  }

  // ---- Saving ----

  function queueSave() {
    host.noteChange?.(text);
    clearTimeout(timer);
    timer = setTimeout(() => {
      void host.saveWorking(text);
    }, 300);
  }

  function flushSave() {
    if (loading) return;
    clearTimeout(timer);
    void host.saveWorking(text);
  }

  /** Save: write the edits into the file, or fall back to Save a Copy where the host can't. */
  export async function save(): Promise<boolean> {
    if (loading || error) return false;
    clearTimeout(timer);
    if (!host.save) {
      await saveCopy();
      return false;
    }
    try {
      const saved = await host.save(text);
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
    if (loading || error) return;
    try {
      await host.saveCopy(text, copyName(doc.name));
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The copy could not be saved."));
    }
  }

  /** Revert to Original: drop every edit and show the opened version again. */
  export async function revert() {
    clearTimeout(timer);
    try {
      await host.revert?.();
      text = await host.readText();
      host.noteChange?.(text);
      await host.saveWorking(text);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The original could not be restored."));
    }
  }

  /** Replace the text, for example to undo a revert. */
  export function setText(next: string) {
    text = next;
    queueSave();
  }

  export function currentText(): string {
    return text;
  }

  // ---- Transform (docs/REDESIGN.md 9.4) ----
  // Line transforms run on the selected lines, or on the whole file when nothing is
  // selected. The result goes in through the editor, so it is one Undo step.
  let panelDef: TransformDef | null = null;
  let panelSettings: TransformSettings = {};
  let panelRange: [number, number] = [0, 0];
  let panelAfter: string[][] | null = null;
  let panelSummary: TransformSummary | null = null;
  let panelBusy = false;
  let panelError = "";
  let panelRun = 0;
  let panelPreviewText: string | null = null;
  const opContext = () => ({ header: false, ext: doc.ext, title: doc.name });

  /** The whole lines the selection touches, or the whole text without a final newline. */
  function lineRange(): [number, number] {
    const whole: [number, number] = [0, text.endsWith("\n") ? text.length - 1 : text.length];
    if (!editor || editor.selectionStart === editor.selectionEnd) return whole;
    let end = editor.selectionEnd;
    if (end > editor.selectionStart && text[end - 1] === "\n") end -= 1;
    const start = text.lastIndexOf("\n", editor.selectionStart - 1) + 1;
    const lineEnd = text.indexOf("\n", end);
    const range: [number, number] = [start, lineEnd < 0 ? text.length : lineEnd];
    return range[1] > range[0] ? range : whole;
  }

  /** Exactly what is selected, or the whole text without a final newline. */
  function selectionRange(): [number, number] {
    if (editor && editor.selectionStart !== editor.selectionEnd) return [editor.selectionStart, editor.selectionEnd];
    return [0, text.endsWith("\n") ? text.length - 1 : text.length];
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

  $: panelLines = panelDef ? text.slice(panelRange[0], panelRange[1]).split("\n").map((line) => [line]) : [];
  $: panelScope = panelDef ? (panelRange[0] === 0 && panelRange[1] >= text.length - 1 ? "the whole file" : "the selected lines") : "";

  /** Run a Transform menu item: at once, or after its panel when it has settings. */
  export function runTransform(id: string) {
    const def = transformById(id);
    if (!def || def.kind !== "text" || loading || error) return;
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
    panelRange = def.range === "selection" ? selectionRange() : def.range === "file" ? [0, text.length] : lineRange();
    if (def.mode === "convert") {
      panelRange = [0, text.length];
      panelDef = def;
      panelSettings = initialSettings(def, { format: firstOption(def, "format", doc.ext) ?? "" });
      void refreshPreview();
      return;
    }
    if (needsPanel(def)) {
      panelDef = def;
      panelSettings = initialSettings(def);
      void refreshPreview();
    } else {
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
      const problem = await host.validateText(text, format);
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
    if (!editor) return;
    let offset = 0;
    for (let at = 1; at < line; at++) {
      const next = text.indexOf("\n", offset);
      if (next < 0) break;
      offset = next + 1;
    }
    const lineEnd = text.indexOf("\n", offset);
    offset = Math.min(offset + Math.max(0, column - 1), lineEnd < 0 ? text.length : lineEnd);
    editor.focus();
    editor.setSelectionRange(offset, offset);
    scrollToOffset(offset);
    updateCaret();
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
      const preview = await host.convertTextPreview(text, from, to as TextTarget, doc.name);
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
      const done = await host.convertText({ text, from, to, name: convertedName(to), title: doc.name });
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
      const result = await host.transformText(text.slice(panelRange[0], panelRange[1]), panelDef.op!(panelSettings, opContext()) as TextOp);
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
      const result = await host.transformText(text.slice(start, end), def.op!(settings, opContext()) as TextOp);
      if (result.summary.changed === 0) {
        host.notify(`${result.summary.message}.`);
        return;
      }
      insertAt(start, end, result.text);
      editor?.setSelectionRange(start, start + result.text.length);
      panelDef = null;
      host.notify(`${result.summary.message}.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The transform could not run."));
    } finally {
      panelBusy = false;
    }
  }

  // ---- The edit menu ----

  function selection(): string {
    if (!editor) return "";
    return text.slice(editor.selectionStart, editor.selectionEnd);
  }

  async function copySelection(cut: boolean) {
    const value = selection();
    if (!value) return;
    try {
      if (host.copyText) await host.copyText(value);
      else await navigator.clipboard.writeText(value);
      if (cut && editor) insertAt(editor.selectionStart, editor.selectionEnd, "");
    } catch {
      host.notify("The clipboard isn't available here. Use ⌘C instead.");
    }
  }

  async function paste() {
    if (!editor) return;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    try {
      const value = await navigator.clipboard.readText();
      insertAt(start, end, value);
    } catch {
      host.notify("The clipboard isn't available here. Use ⌘V instead.");
    }
  }

  function history(kind: "undo" | "redo") {
    editor?.focus();
    document.execCommand(kind);
  }

  function openEditorMenu(x: number, y: number) {
    if (!host.showMenu) return;
    const hasSelection = Boolean(selection());
    const items: WorkspaceMenuItem[] = [
      { label: "Undo", icon: "undo", action: () => history("undo") },
      { label: "Redo", icon: "redo", action: () => history("redo") },
      { separator: true },
      { label: "Cut", icon: "scissors", disabled: !hasSelection, action: () => void copySelection(true) },
      { label: "Copy", icon: "copy", disabled: !hasSelection, action: () => void copySelection(false) },
      { label: "Paste", icon: "file", action: () => void paste() },
      { label: "Select All", action: () => { editor?.focus(); editor?.select(); } },
      { separator: true },
      { label: "Find…", icon: "search", action: () => void find() },
      { label: "Find and Replace…", icon: "search", action: () => void find(true) },
    ];
    if (hasSelection && host.transformText) {
      // The selected text: change its case, sort its lines, encode or decode it.
      items.push({ separator: true });
      for (const id of ["upper-case", "lower-case", "title-case", "sort-lines", "base64-encode", "base64-decode", "url-encode", "url-decode"]) {
        const def = transformById(id);
        if (def) items.push({ label: def.label, icon: "wand", action: () => runTransform(id) });
      }
    }
    host.showMenu(x, y, items);
  }

  function editorMenu(event: MouseEvent) {
    if (!host.showMenu) return;
    event.preventDefault();
    event.stopPropagation();
    openEditorMenu(event.clientX, event.clientY);
  }

  function editorKeydown(event: KeyboardEvent) {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "f") {
      event.preventDefault();
      event.stopPropagation();
      void find(event.altKey);
      return;
    }
    if (mod && event.key.toLowerCase() === "g" && matches.length) {
      event.preventDefault();
      stepFind(event.shiftKey ? -1 : 1);
      return;
    }
    if (code && event.key === "Tab" && !event.shiftKey && !mod && editor) {
      // Code files take a Tab; elsewhere Tab moves on.
      event.preventDefault();
      insertAt(editor.selectionStart, editor.selectionEnd, "\t");
      return;
    }
    if (!host.showMenu) return;
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget as HTMLTextAreaElement;
    const rect = target.getBoundingClientRect();
    openEditorMenu(rect.left + 32, rect.top + 44);
  }

  let selected = "";
  $: counts = countText(text);
  $: selectedCounts = selected ? countText(selected) : null;
  const format = (value: number) => value.toLocaleString("en-US");

  function updateCaret() {
    if (!editor) return;
    selected = editor.selectionStart === editor.selectionEnd ? "" : text.slice(editor.selectionStart, editor.selectionEnd);
    const before = text.slice(0, editor.selectionStart);
    const lines = before.split("\n");
    caret = { line: lines.length, column: lines[lines.length - 1].length + 1 };
  }

  function syncScroll() {
    // Local references: assigning through `mirror.` would mark it changed and rerun $: blocks.
    const area = editor;
    const overlay = mirror;
    const numbers = gutter;
    if (!area) return;
    if (overlay) {
      overlay.scrollTop = area.scrollTop;
      overlay.scrollLeft = area.scrollLeft;
    }
    if (numbers) numbers.scrollTop = area.scrollTop;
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

  onMount(async () => {
    try {
      const [original, working] = await Promise.all([host.readText(), host.loadWorking()]);
      text = (working ?? original).replace(/\r\n?/g, "\n");
      description = (await host.describeText?.().catch(() => null)) ?? null;
    } catch (err) {
      error = err instanceof Error ? err.message : "This file could not be read.";
    } finally {
      loading = false;
    }
  });
</script>

<div class="desk-text-shell">
<div class="desk-text">
  <div class="desk-workspace-tools">
    <label class="toggle"><input type="checkbox" bind:checked={wrap} /> Wrap lines</label>
    <label class="toggle" title={wrap ? "Line numbers show when lines don't wrap" : ""}>
      <input type="checkbox" bind:checked={lineNumbers} disabled={wrap} /> Line numbers
    </label>
    <span class="tools-end">
      {#if markdown && host.markdownHtml}
        <label class="toggle">Preview
          <select bind:value={previewMode} aria-label="Markdown preview">
            <option value="off">Off</option>
            <option value="side">Side by side</option>
            <option value="only">Preview only</option>
          </select>
        </label>
      {/if}
      <button type="button" class="tool" onclick={() => void find()}>Find…</button>
    </span>
  </div>

  {#if findOpen}
    <div class="find-bar" role="search">
      <div class="find-row">
        <input
          bind:this={findInput}
          bind:value={query}
          type="search"
          placeholder="Find"
          aria-label="Find"
          onkeydown={findKeydown}
          oninput={() => (current = -1)}
        />
        <span class="count" aria-live="polite">
          {#if patternError}<span class="pattern-error" title={patternError}>Not a valid pattern</span>{:else if query}{matches.length ? `${current < 0 ? 0 : current + 1} of ${matches.length}` : "No matches"}{/if}
        </span>
        <button type="button" class="tool" aria-label="Previous match" disabled={!matches.length} onclick={() => stepFind(-1)}>‹</button>
        <button type="button" class="tool" aria-label="Next match" disabled={!matches.length} onclick={() => stepFind(1)}>›</button>
        <label class="toggle"><input type="checkbox" bind:checked={matchCase} /> Match case</label>
        <label class="toggle" title="Use a regular expression. Replace with $1, $2… for its groups."><input type="checkbox" bind:checked={useRegex} aria-label="Regular expression" oninput={() => (current = -1)} /> <code>.*</code></label>
        <button type="button" class="tool" onclick={() => (replaceOpen = !replaceOpen)}>{replaceOpen ? "Hide Replace" : "Replace…"}</button>
        <button type="button" class="tool" title="Close Find" onclick={closeFind}>Done</button>
      </div>
      {#if replaceOpen}
        <div class="find-row">
          <input
            bind:value={replacement}
            type="text"
            placeholder="Replace with"
            aria-label="Replace with"
            onkeydown={(event) => {
              if (event.key === "Enter") { event.preventDefault(); void replaceOne(); }
              else if (event.key === "Escape") { event.preventDefault(); closeFind(); }
            }}
          />
          <button type="button" class="tool" disabled={!matches.length} onclick={() => void replaceOne()}>Replace</button>
          <button type="button" class="tool" disabled={!matches.length} onclick={() => void replaceAll()}>Replace All</button>
        </div>
      {/if}
    </div>
  {/if}

  {#if loading}
    <p class="desk-empty">Reading the file…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else}
    <div class="editor-row">
    <div class="editor-frame" class:mono={code} class:nowrap={!wrap} class:hidden={previewMode === "only"}>
      {#if showGutter}
        <div class="gutter" bind:this={gutter} aria-hidden="true">
          {#each Array.from({ length: lineCount }, (_, index) => index + 1) as number}
            <div>{number}</div>
          {/each}
        </div>
      {/if}
      <div class="editor-stack">
        {#if findOpen && matches.length}
          <div class="mirror" bind:this={mirror} aria-hidden="true">{#each segments as part}{#if part.mark}<mark class={part.mark}>{part.text}</mark>{:else}{part.text}{/if}{/each}</div>
        {/if}
        <textarea
          bind:this={editor}
          class="desk-textarea"
          bind:value={text}
          spellcheck={!code}
          wrap={wrap ? "soft" : "off"}
          aria-label={`Edit ${doc.name}`}
          oninput={() => { queueSave(); updateCaret(); }}
          onkeyup={updateCaret}
          onclick={updateCaret}
          onselect={updateCaret}
          onscroll={syncScroll}
          oncontextmenu={editorMenu}
          onkeydown={editorKeydown}
        ></textarea>
      </div>
    </div>
    {#if markdown && previewMode !== "off"}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
      <article class="md-preview" aria-label="Preview" onclick={previewClick}>{@html previewHtml}</article>
    {/if}
    </div>
  {/if}
</div>
{#if panelDef}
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
    onClose={() => { panelDef = null; editor?.focus(); }}
  />
{/if}
</div>

{#if showFooter}
<footer class="desk-window-footer">
  <span>Line {caret.line}, column {caret.column}</span>
  <span>{format(lineCount)} {lineCount === 1 ? "line" : "lines"}</span>
  <span>{format(counts.words)} {counts.words === 1 ? "word" : "words"} · {format(counts.characters)} {counts.characters === 1 ? "character" : "characters"}</span>
  {#if selectedCounts}<span>Selected: {format(selectedCounts.words)} {selectedCounts.words === 1 ? "word" : "words"} · {format(selectedCounts.characters)} {selectedCounts.characters === 1 ? "character" : "characters"}</span>{/if}
  <span>{doc.ext.toUpperCase()}</span>
  {#if shownDescription}<span title={Object.keys(saveFormat).length ? "Save changes the file to this encoding and these line endings" : "Save keeps this encoding and these line endings"}>{shownDescription.encoding} · {shownDescription.lineEnding}{Object.keys(saveFormat).length ? " (on Save)" : ""}</span>{/if}
</footer>
{/if}

<style>
  .desk-text-shell { flex: 1; min-height: 0; display: flex; }
  .desk-text {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 12px 16px 0;
    background: var(--bg-canvas);
  }
  .desk-workspace-tools,
  .find-row {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: none;
    color: var(--text-secondary);
    font-size: 12px;
  }
  .desk-workspace-tools { margin-bottom: 8px; }
  .tools-end { margin-left: auto; display: flex; align-items: center; gap: 12px; }
  .toggle { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
  .toggle:has(input:disabled) { opacity: 0.55; cursor: default; }
  .tool {
    height: 28px;
    padding: 0 10px;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
    white-space: nowrap;
    cursor: pointer;
  }
  .tool:disabled {
    border-color: var(--border-subtle);
    background: transparent;
    color: var(--text-secondary);
    cursor: default;
  }
  .desk-workspace-tools select {
    height: 28px;
    padding: 0 6px;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
  }
  .find-bar {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 8px;
    padding: 8px 10px;
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: var(--bg-subtle);
  }
  .find-row input[type="search"],
  .find-row input[type="text"] {
    width: 220px;
    padding: 4px 8px;
    border: 1px solid var(--control-border);
    border-radius: 6px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 13px;
  }
  .count { min-width: 74px; font-variant-numeric: tabular-nums; }
  .pattern-error { color: var(--file-pdf); }
  .toggle code { font-size: 11px; }
  .editor-row { flex: 1; min-height: 0; display: flex; gap: 12px; }
  .editor-frame.hidden { display: none; }
  .md-preview {
    flex: 1;
    min-width: 0;
    margin-bottom: 16px;
    padding: 16px 24px;
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: var(--bg-surface);
    color: var(--text-primary);
    overflow: auto;
    font: 400 14px/1.6 var(--font-ui);
  }
  .md-preview :global(h1), .md-preview :global(h2), .md-preview :global(h3) { line-height: 1.25; margin: 1.2em 0 0.5em; }
  .md-preview :global(:first-child) { margin-top: 0; }
  .md-preview :global(pre) { padding: 10px 12px; border-radius: 6px; background: var(--bg-subtle); overflow: auto; }
  .md-preview :global(code) { font: 12.5px/1.5 var(--font-mono); }
  .md-preview :global(blockquote) { margin: 0; padding-left: 12px; border-left: 3px solid var(--border-subtle); color: var(--text-secondary); }
  .md-preview :global(table) { border-collapse: collapse; }
  .md-preview :global(th), .md-preview :global(td) { padding: 4px 10px; border: 1px solid var(--border-subtle); }
  .md-preview :global(img) { max-width: 100%; }
  .md-preview :global(a) { color: var(--text-link, #2563eb); }
  .editor-frame {
    flex: 1;
    min-height: 0;
    display: flex;
    margin-bottom: 16px;
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: var(--bg-surface);
    overflow: hidden;
    --editor-font: 400 14px/1.65 var(--font-ui);
  }
  .editor-frame.mono { --editor-font: 400 13px/1.6 var(--font-mono); }
  .editor-frame:focus-within { outline: 1px solid var(--focus-ring); outline-offset: -1px; }
  .gutter {
    flex: none;
    min-width: 44px;
    padding: 16px 8px;
    overflow: hidden;
    border-right: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font: var(--editor-font);
    text-align: right;
    font-variant-numeric: tabular-nums;
    user-select: none;
  }
  .editor-stack { position: relative; flex: 1; min-width: 0; display: flex; }
  .desk-textarea,
  .mirror {
    margin: 0;
    padding: 16px 20px;
    border: 0;
    font: var(--editor-font);
    tab-size: 4;
    white-space: pre-wrap;
    overflow-wrap: break-word;
    scrollbar-gutter: stable;
  }
  .nowrap .desk-textarea,
  .nowrap .mirror { white-space: pre; overflow-wrap: normal; }
  .desk-textarea {
    position: relative;
    flex: 1;
    min-height: 0;
    resize: none;
    background: transparent;
    color: var(--text-primary);
    overflow: auto;
  }
  .desk-textarea:focus { outline: none; }
  .mirror {
    position: absolute;
    inset: 0;
    overflow: hidden;
    color: transparent;
    pointer-events: none;
  }
  .mirror mark { color: transparent; border-radius: 2px; background: var(--highlight-match); }
  .mirror mark.active { background: var(--highlight-match-active); }
  .desk-empty { padding: 18px; color: var(--text-secondary); font-size: 13px; }
  @media (max-width: 720px) {
    .desk-workspace-tools,
    .find-row { flex-wrap: wrap; }
  }
</style>
