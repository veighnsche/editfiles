// Collapsible tree representation for JSON and XML documents, with JSONPath / XPath
// generation, filtering and unescaped copy values. Pure and host-agnostic.

export type TreeNodeKind =
  | "object"
  | "array"
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "element"
  | "attribute"
  | "text";

export interface TreeNode {
  id: string;
  key: string;
  path: string;
  kind: TreeNodeKind;
  summary?: string;
  displayValue?: string;
  /** Exact text copied by "Copy Value" (unescaped string or formatted subtree). */
  copyValue: string;
  /** Set when a string/text value is an http(s) URL. */
  url?: string;
  children?: TreeNode[];
  depth: number;
}

export interface TreeBuildResult {
  root: TreeNode | null;
  count: number;
  truncated: boolean;
  error: string;
}

const MAX_DISPLAY = 180;
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function clipDisplay(value: string): string {
  return value.length > MAX_DISPLAY ? `${value.slice(0, MAX_DISPLAY)}…` : value;
}

function urlOf(value: string): string | undefined {
  const trimmed = value.trim();
  return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : undefined;
}

function jsonChildPath(parent: string, key: string | number): string {
  if (typeof key === "number") return `${parent}[${key}]`;
  if (IDENT.test(key)) return `${parent}.${key}`;
  return `${parent}[${JSON.stringify(key)}]`;
}

/** Build a collapsible tree from JSON text, capped at `maxNodes` to keep huge files responsive. */
export function buildJsonTree(source: string, maxNodes = 25_000): TreeBuildResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (err) {
    return {
      root: null,
      count: 0,
      truncated: false,
      error: err instanceof Error ? err.message : "Not valid JSON.",
    };
  }

  let count = 0;
  let truncated = false;

  function visit(value: unknown, key: string, path: string, depth: number): TreeNode | null {
    if (count >= maxNodes) {
      truncated = true;
      return null;
    }
    count += 1;
    const id = path;

    if (value === null) {
      return { id, key, path, kind: "null", displayValue: "null", copyValue: "null", depth };
    }
    if (typeof value === "boolean") {
      const text = String(value);
      return { id, key, path, kind: "boolean", displayValue: text, copyValue: text, depth };
    }
    if (typeof value === "number") {
      const text = String(value);
      return { id, key, path, kind: "number", displayValue: text, copyValue: text, depth };
    }
    if (typeof value === "string") {
      return {
        id,
        key,
        path,
        kind: "string",
        displayValue: JSON.stringify(clipDisplay(value)),
        copyValue: value,
        url: urlOf(value),
        depth,
      };
    }
    if (Array.isArray(value)) {
      const children: TreeNode[] = [];
      for (let i = 0; i < value.length; i++) {
        const child = visit(value[i], `[${i}]`, jsonChildPath(path, i), depth + 1);
        if (!child) break;
        children.push(child);
      }
      return {
        id,
        key,
        path,
        kind: "array",
        summary: `[${value.length} ${value.length === 1 ? "item" : "items"}]`,
        copyValue: JSON.stringify(value, null, 2),
        children,
        depth,
      };
    }
    if (typeof value === "object") {
      const entries = Object.entries(value as Record<string, unknown>);
      const children: TreeNode[] = [];
      for (const [k, v] of entries) {
        const child = visit(v, k, jsonChildPath(path, k), depth + 1);
        if (!child) break;
        children.push(child);
      }
      return {
        id,
        key,
        path,
        kind: "object",
        summary: `{${entries.length} ${entries.length === 1 ? "key" : "keys"}}`,
        copyValue: JSON.stringify(value, null, 2),
        children,
        depth,
      };
    }
    const fallback = String(value);
    return { id, key, path, kind: "string", displayValue: fallback, copyValue: fallback, depth };
  }

  const root = visit(parsed, "$", "$", 0);
  return { root, count, truncated, error: "" };
}

/** Build a collapsible tree from XML text using the platform DOMParser. */
export function buildXmlTree(source: string, maxNodes = 25_000): TreeBuildResult {
  if (typeof DOMParser === "undefined") {
    return { root: null, count: 0, truncated: false, error: "XML tree view is unavailable here." };
  }
  const doc = new DOMParser().parseFromString(source, "application/xml");
  const errNode = doc.querySelector("parsererror");
  if (errNode) {
    const message = errNode.textContent?.trim().split("\n")[0] || "Not valid XML.";
    return { root: null, count: 0, truncated: false, error: message };
  }
  const rootEl = doc.documentElement;
  if (!rootEl) {
    return { root: null, count: 0, truncated: false, error: "There is no element in this file." };
  }

  const serializer = typeof XMLSerializer !== "undefined" ? new XMLSerializer() : null;
  let count = 0;
  let truncated = false;

  function visitElement(el: Element, path: string, depth: number): TreeNode | null {
    if (count >= maxNodes) {
      truncated = true;
      return null;
    }
    count += 1;

    const childElements = [...el.children];
    const attrs = [...el.attributes];
    const directText = [...el.childNodes]
      .filter((node) => node.nodeType === 3 || node.nodeType === 4)
      .map((node) => node.textContent ?? "")
      .join("")
      .trim();

    // Simple leaf element with text and no attributes: show value inline for compact scanning.
    if (!childElements.length && !attrs.length) {
      return {
        id: path,
        key: `<${el.tagName}>`,
        path,
        kind: "element",
        displayValue: directText ? clipDisplay(directText) : "(empty)",
        copyValue: directText || (serializer ? serializer.serializeToString(el) : ""),
        url: directText ? urlOf(directText) : undefined,
        depth,
      };
    }

    const children: TreeNode[] = [];
    for (const attr of attrs) {
      if (count >= maxNodes) {
        truncated = true;
        break;
      }
      count += 1;
      const attrPath = `${path}/@${attr.name}`;
      children.push({
        id: attrPath,
        key: `@${attr.name}`,
        path: attrPath,
        kind: "attribute",
        displayValue: JSON.stringify(clipDisplay(attr.value)),
        copyValue: attr.value,
        url: urlOf(attr.value),
        depth: depth + 1,
      });
    }

    if (directText && childElements.length > 0) {
      if (count < maxNodes) {
        count += 1;
        children.push({
          id: `${path}/text()`,
          key: "#text",
          path: `${path}/text()`,
          kind: "text",
          displayValue: clipDisplay(directText),
          copyValue: directText,
          url: urlOf(directText),
          depth: depth + 1,
        });
      } else {
        truncated = true;
      }
    }

    // Count sibling tags to generate accurate 1-based XPath predicates when names repeat.
    const tagTotals = new Map<string, number>();
    for (const child of childElements) {
      tagTotals.set(child.tagName, (tagTotals.get(child.tagName) ?? 0) + 1);
    }
    const tagSeen = new Map<string, number>();
    for (const child of childElements) {
      const seen = (tagSeen.get(child.tagName) ?? 0) + 1;
      tagSeen.set(child.tagName, seen);
      const suffix = (tagTotals.get(child.tagName) ?? 1) > 1 ? `[${seen}]` : "";
      const childNode = visitElement(child, `${path}/${child.tagName}${suffix}`, depth + 1);
      if (!childNode) break;
      children.push(childNode);
    }

    const parts: string[] = [];
    if (attrs.length) parts.push(`${attrs.length} ${attrs.length === 1 ? "attr" : "attrs"}`);
    if (childElements.length) parts.push(`${childElements.length} ${childElements.length === 1 ? "child" : "children"}`);
    return {
      id: path,
      key: `<${el.tagName}>`,
      path,
      kind: "element",
      summary: parts.length ? `(${parts.join(", ")})` : undefined,
      displayValue: !childElements.length && directText ? clipDisplay(directText) : undefined,
      copyValue: !childElements.length && directText ? directText : serializer ? serializer.serializeToString(el) : el.outerHTML,
      url: !childElements.length && directText ? urlOf(directText) : undefined,
      children: children.length ? children : undefined,
      depth,
    };
  }

  const root = visitElement(rootEl, `/${rootEl.tagName}`, 0);
  return { root, count, truncated, error: "" };
}

/** Nodes expanded by default: root and first level so the file is immediately scannable. */
export function defaultExpanded(root: TreeNode | null, maxDepth = 1): Set<string> {
  const expanded = new Set<string>();
  if (!root) return expanded;
  function walk(node: TreeNode) {
    if (node.children?.length && node.depth <= maxDepth) {
      expanded.add(node.id);
      for (const child of node.children) walk(child);
    }
  }
  walk(root);
  return expanded;
}

/** Collect every expandable node id (for Expand All). */
export function allExpandableIds(root: TreeNode | null): Set<string> {
  const expanded = new Set<string>();
  if (!root) return expanded;
  function walk(node: TreeNode) {
    if (node.children?.length) {
      expanded.add(node.id);
      for (const child of node.children) walk(child);
    }
  }
  walk(root);
  return expanded;
}

/**
 * Visible rows in display order. When `filter` is set, only matching nodes and their
 * ancestors are kept so searching a deep structure reveals matches automatically.
 */
export function flattenTree(root: TreeNode | null, expanded: Set<string>, filter: string): TreeNode[] {
  if (!root) return [];
  const needle = filter.trim().toLowerCase();
  const rows: TreeNode[] = [];

  if (!needle) {
    function walk(node: TreeNode) {
      rows.push(node);
      if (node.children?.length && expanded.has(node.id)) {
        for (const child of node.children) walk(child);
      }
    }
    walk(root);
    return rows;
  }

  function matches(node: TreeNode): boolean {
    return (
      node.key.toLowerCase().includes(needle) ||
      (node.displayValue?.toLowerCase().includes(needle) ?? false) ||
      node.path.toLowerCase().includes(needle)
    );
  }

  function walkFiltered(node: TreeNode): TreeNode[] {
    const childRows = node.children ? node.children.flatMap(walkFiltered) : [];
    if (matches(node) || childRows.length > 0) {
      return [node, ...childRows];
    }
    return [];
  }

  return walkFiltered(root);
}
