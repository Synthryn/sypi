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

const TOKEN =
  /<!--[\s\S]*?-->|<![^>]*>|<\?[^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gu;

export function parse(html: string): El {
  const root: El = { tag: "#root", attrs: {}, children: [], parent: undefined };
  let current = root;
  let last = 0;
  const text = (end: number) => {
    if (end > last) current.children.push(html.slice(last, end));
  };
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(html); match; match = TOKEN.exec(html)) {
    text(match.index);
    last = TOKEN.lastIndex;
    const name = match[2]?.toLowerCase();
    if (name === undefined) continue;
    if (match[1]) {
      // Close the nearest open element with this name; a stray end tag is ignored.
      for (let open: El | undefined = current; open && open !== root; open = open.parent)
        if (open.tag === name) {
          current = open.parent ?? root;
          break;
        }
      continue;
    }
    const closes = Object.hasOwn(IMPLIED_CLOSE, name) ? IMPLIED_CLOSE[name] : undefined;
    if (closes)
      for (let open: El | undefined = current; open && open !== root; open = open.parent) {
        if (closes.includes(open.tag)) {
          current = open.parent ?? root;
          break;
        }
        if (SCOPE.test(open.tag)) break;
      }
    const el: El = { tag: name, attrs: attributes(match[3] ?? ""), children: [], parent: current };
    current.children.push(el);
    if (VOID.test(name) || (match[3] ?? "").endsWith("/")) continue;
    if (RAW.test(name)) {
      const close = new RegExp(`</${name}\\s*>`, "giu");
      close.lastIndex = last;
      const end = close.exec(html);
      const body = html.slice(last, end ? end.index : html.length);
      if (name === "title" || name === "textarea") el.children.push(body);
      last = end ? end.index + end[0].length : html.length;
      TOKEN.lastIndex = last;
      continue;
    }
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
export const textOf = (el: El | string): string =>
  typeof el === "string" ? decode(el) : el.children.map((child) => textOf(child)).join("");
