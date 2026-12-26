/** A tolerant HTML tree: enough structure to pick the main content and walk it, not a browser DOM. */
export interface El {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: (El | string)[];
  parent: El | undefined;
}

const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/u;
/** Raw-text elements: their body is never markup. */
const RAW = /^(?:script|style|textarea|title|noscript|template)$/u;
/** Opening the key implicitly closes an open element of one of these tags (up to a scope boundary). */
const IMPLIED_CLOSE: Readonly<Record<string, readonly string[]>> = {
  li: ["li"],
  dt: ["dt", "dd"],
  dd: ["dt", "dd"],
  tr: ["tr", "td", "th"],
  td: ["td", "th"],
  th: ["td", "th"],
  option: ["option"],
  p: ["p"],
  h1: ["p"],
  h2: ["p"],
  h3: ["p"],
  ul: ["p"],
  ol: ["p"],
  table: ["p"],
  pre: ["p"],
  blockquote: ["p"],
  div: ["p"],
};
const SCOPE = /^(?:ul|ol|table|div|section|article|body|blockquote)$/u;

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
  bull: "•",
  middot: "·",
  laquo: "«",
  raquo: "»",
  euro: "€",
  times: "×",
  rarr: "→",
  larr: "←",
};
export function decode(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(
    /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]{2,8}));/gu,
    (all: string, d?: string, h?: string, n?: string) => {
      if (n) return Object.hasOwn(NAMED, n) ? (NAMED[n] ?? all) : all;
      const code = d ? Number(d) : Number.parseInt(h ?? "", 16);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : all;
    },
  );
}

const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;
function attributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of source.matchAll(ATTRIBUTE)) {
    const name = (match[1] ?? "").toLowerCase();
    if (!(name in attrs)) attrs[name] = decode(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

const TAG_START = /<(?:[!?]|(\/?)([a-zA-Z][a-zA-Z0-9:-]*))/gu;
/** Deeper elements stay siblings: the converter does work for every level around a text. */
const MAX_DEPTH = 64;

/**
 * Where the tag holding each position ends (its `>` outside quotes), or -1. One pass from the end:
 * searching forward from every `<` of an unfinished tag takes minutes on a hostile page.
 */
function tagEnds(html: string): Int32Array {
  const ends = new Int32Array(html.length + 1).fill(-1);
  const quotes = { '"': -1, "'": -1 };
  for (let at = html.length - 1; at >= 0; at--) {
    const char = html[at];
    if (char === ">") ends[at] = at;
    else if (char === '"' || char === "'") {
      const closing = quotes[char];
      ends[at] = closing < 0 ? -1 : (ends[closing + 1] ?? -1);
      quotes[char] = at;
    } else ends[at] = ends[at + 1] ?? -1;
  }
  return ends;
}

/** `indexOf` for positions that only grow: text already searched is not searched again. */
function finder(html: string, wanted: string): (from: number) => number {
  let found = -2;
  return (from) => {
    if (found !== -1 && found < from) found = html.indexOf(wanted, from);
    return found;
  };
}

export function parse(html: string): El {
  const root: El = { tag: "#root", attrs: {}, children: [], parent: undefined };
  let current = root;
  let depth = 0;
  let last = 0;
  const ends = tagEnds(html);
  const commentEnd = finder(html, "-->");
  const bracket = finder(html, ">");
  /** Closes the nearest open element of these tags, unless a `boundary` element comes first. */
  const close = (tags: readonly string[], boundary?: RegExp) => {
    let up = 1;
    for (let open: El | undefined = current; open && open !== root; open = open.parent, up++) {
      if (tags.includes(open.tag)) {
        current = open.parent ?? root;
        depth -= up;
        return;
      }
      if (boundary?.test(open.tag)) return;
    }
  };
  const text = (end: number) => {
    if (end > last) current.children.push(html.slice(last, end));
  };
  TAG_START.lastIndex = 0;
  for (let match = TAG_START.exec(html); match; match = TAG_START.exec(html)) {
    const inside = TAG_START.lastIndex;
    const name = match[2]?.toLowerCase();
    let end = name === undefined ? bracket(inside) : (ends[inside] ?? -1);
    if (html.startsWith("<!--", match.index)) {
      const comment = commentEnd(match.index + 4);
      if (comment >= 0) end = comment + 2;
    }
    // Never finished: the `<` is text.
    if (end < 0) continue;
    text(match.index);
    last = end + 1;
    TAG_START.lastIndex = last;
    if (name === undefined) continue;
    if (match[1]) {
      // A stray end tag is ignored.
      close([name]);
      continue;
    }
    const closes = Object.hasOwn(IMPLIED_CLOSE, name) ? IMPLIED_CLOSE[name] : undefined;
    if (closes) close(closes, SCOPE);
    const source = html.slice(inside, end);
    const el: El = { tag: name, attrs: attributes(source), children: [], parent: current };
    current.children.push(el);
    if (VOID.test(name) || source.endsWith("/")) continue;
    if (RAW.test(name)) {
      const closing = new RegExp(`</${name}\\s*>`, "giu");
      closing.lastIndex = last;
      const found = closing.exec(html);
      const body = html.slice(last, found ? found.index : html.length);
      if (name === "title" || name === "textarea") el.children.push(body);
      last = found ? found.index + found[0].length : html.length;
      TAG_START.lastIndex = last;
      continue;
    }
    if (depth >= MAX_DEPTH) continue;
    depth++;
    current = el;
  }
  // A page cut at the response cap may end inside a tag: that fragment is not text.
  const tail = html.slice(last);
  const cut = tail.lastIndexOf("<");
  if (tail.length > 0)
    current.children.push(cut >= 0 && !tail.includes(">", cut) ? tail.slice(0, cut) : tail);
  return root;
}

export function walk(el: El, visit: (el: El) => void): void {
  for (const child of el.children)
    if (typeof child !== "string") {
      visit(child);
      walk(child, visit);
    }
}
export function textOf(el: El | string): string {
  if (typeof el === "string") return decode(el);
  const parts: string[] = [];
  const collect = (from: El): void => {
    for (const child of from.children)
      if (typeof child === "string") parts.push(decode(child));
      else collect(child);
  };
  collect(el);
  return parts.join("");
}
