import type { Check, Helpers, PageDocument, PageElement, PageOptions } from "./types.ts";

declare const document: PageDocument;
declare const location: { readonly href: string };
declare const CSS: { escape(text: string): string };

/** A selector that finds the element: its unique id, or the path from the top. */
export function selectorOf(el: PageElement): string {
  const parts: string[] = [];
  for (
    let node: PageElement | null = el;
    node !== null && node !== document.documentElement;
    node = node.parentElement
  ) {
    if (node.id !== "" && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
      parts.unshift(`#${CSS.escape(node.id)}`);
      break;
    }
    const tag = node.localName;
    const same = node.parentElement
      ? Array.from(node.parentElement.children).filter((child) => child.localName === tag)
      : [];
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
  }
  return parts.length === 0 ? "html" : parts.join(" > ");
}

/** The element's opening tag and, for a leaf, its text; cut at `limit` characters. */
export function snippetOf(el: PageElement, limit: number): string {
  const open = (el.cloneNode(false) as PageElement).outerHTML.replace(/<\/[^>]*>$/u, "");
  const text = el.children.length === 0 ? (el.textContent ?? "").replace(/\s+/gu, " ").trim() : "";
  const close =
    text === "" || el.localName === "img" ? "" : `${text.slice(0, limit)}</${el.localName}>`;
  const whole = `${open}${close}`.replace(/\s+/gu, " ");
  return whole.length > limit ? `${whole.slice(0, limit)}…` : whole;
}

/** Runs each wanted check and describes the elements it found; returns JSON text. */
export function runChecks(h: Helpers, checks: Record<string, Check>, opts: PageOptions): string {
  const rules: Record<string, unknown> = {};
  const failed: string[] = [];
  for (const id of opts.rules) {
    const check = checks[id];
    if (check === undefined) continue;
    try {
      const hits = check(h);
      if (hits.length > 0)
        rules[id] = {
          count: hits.length,
          nodes: hits.slice(0, opts.nodes).map((hit) => ({
            selector: selectorOf(hit.el),
            snippet: snippetOf(hit.el, opts.snippet),
            detail: hit.detail ?? "",
          })),
        };
    } catch {
      failed.push(id);
    }
  }
  return JSON.stringify({
    title: document.title,
    href: location.href,
    elements: h.all.length,
    rules,
    failed,
  });
}
