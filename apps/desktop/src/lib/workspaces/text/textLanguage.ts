// Syntax highlighting, bracket matching and code folding for TextWorkspace.
// All colours come from semantic `--syntax-*` tokens in tokens.css, so light and dark
// themes stay calibrated and components never carry raw hex values.

import type { Extension } from "@codemirror/state";
import { HighlightStyle, bracketMatching, foldGutter, foldKeymap, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { json } from "@codemirror/lang-json";
import { xml } from "@codemirror/lang-xml";
import { markdown } from "@codemirror/lang-markdown";
import { yaml } from "@codemirror/lang-yaml";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { javascript } from "@codemirror/lang-javascript";
import { sql } from "@codemirror/lang-sql";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";

const editFilesHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.moduleKeyword], color: "var(--syntax-keyword)", fontWeight: "500" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--syntax-property)" },
  { tag: [tags.string, tags.attributeValue, tags.special(tags.string)], color: "var(--syntax-string)" },
  { tag: [tags.number, tags.integer, tags.float], color: "var(--syntax-number)" },
  { tag: [tags.bool, tags.null, tags.atom, tags.self], color: "var(--syntax-atom)", fontWeight: "500" },
  { tag: [tags.tagName, tags.typeName, tags.className, tags.namespace], color: "var(--syntax-tag)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: "var(--syntax-comment)", fontStyle: "italic" },
  { tag: [tags.punctuation, tags.separator, tags.bracket, tags.angleBracket, tags.squareBracket, tags.brace], color: "var(--syntax-punctuation)" },
  { tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3], color: "var(--syntax-keyword)", fontWeight: "500" },
  { tag: [tags.link, tags.url], color: "var(--action-primary)", textDecoration: "underline" },
  { tag: [tags.emphasis], fontStyle: "italic" },
  { tag: [tags.strong], fontWeight: "500" },
  { tag: [tags.monospace], fontFamily: "var(--font-mono)" },
]);

/** Sniff a language for extensionless or unfamiliar files from their opening bytes. */
function sniffLanguage(sample: string): Extension | null {
  const trimmed = sample.trimStart();
  if (!trimmed) return null;
  if (trimmed.startsWith("<?xml") || trimmed.startsWith("<svg")) return xml();
  if (/^<!doctype\s+html\b|^<html\b/i.test(trimmed)) return html();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const end = sample.trimEnd();
    if (end.endsWith("}") || end.endsWith("]") || /^[\[{]\s*"/.test(trimmed)) return json();
  }
  return null;
}

function languageFor(ext: string, sampleText?: string): Extension | null {
  switch (ext.toLowerCase().replace(/^\./, "")) {
    case "json":
    case "jsonc":
    case "geojson":
    case "ndjson":
    case "jsonl":
      return json();
    case "xml":
    case "svg":
    case "plist":
      return xml();
    case "md":
    case "markdown":
      return markdown();
    case "yaml":
    case "yml":
      return yaml();
    case "html":
    case "htm":
    case "vue":
    case "svelte":
      return html();
    case "css":
    case "scss":
    case "less":
      return css();
    case "js":
    case "mjs":
    case "cjs":
      return javascript();
    case "jsx":
      return javascript({ jsx: true });
    case "ts":
      return javascript({ typescript: true });
    case "tsx":
      return javascript({ jsx: true, typescript: true });
    case "sql":
      return sql();
    case "py":
      return python();
    case "rs":
      return rust();
    default:
      return sampleText ? sniffLanguage(sampleText) : null;
  }
}

/** Syntax highlighting, bracket matching and (when enabled) code folding for `ext`. */
export function languageExtensions(ext: string, sampleText?: string): { extensions: Extension[]; foldable: boolean } {
  const lang = languageFor(ext, sampleText);
  if (!lang) return { extensions: [], foldable: false };
  return {
    extensions: [lang, syntaxHighlighting(editFilesHighlightStyle), bracketMatching()],
    foldable: true,
  };
}

export function foldExtensions(enabled: boolean): Extension[] {
  if (!enabled) return [];
  return [
    foldGutter({
      openText: "▾",
      closedText: "▸",
      markerDOM(open) {
        const span = document.createElement("span");
        span.className = "cm-fold-glyph";
        span.textContent = open ? "▾" : "▸";
        span.title = open ? "Collapse section" : "Expand section";
        return span;
      },
    }),
  ];
}

export { foldKeymap };
