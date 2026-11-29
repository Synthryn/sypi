/** A tolerant reader of Confluence storage format: XHTML with `ac:` and `ri:` elements, CDATA and HTML entities. */
export interface El {
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: Node[];
}
export type Node = El | string;

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  rarr: "→",
  larr: "←",
  times: "×",
  euro: "€",
};
/** Entities decoded; one that is unknown stays as written. */
export const decode = (value: string): string =>
  value.replaceAll(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/giu, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[name.toLowerCase()] ?? whole;
  });

const VOID = new Set(["br", "hr", "img", "col", "input", "meta", "link"]);
const TOKEN =
  /<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<!--[\s\S]*?(?:-->|$)|<[?!][^>]*>|<(\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|<(?![A-Za-z/])|([^<]+)/gu;
const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;

/** The elements of `source`; markup that is cut off or unbalanced yields what was read. */
export function parse(source: string): Node[] {
  const root: El = { name: "", attrs: {}, children: [] };
  const stack: El[] = [root];
  const top = () => stack[stack.length - 1] ?? root;
  for (const token of source.matchAll(TOKEN)) {
    const [, cdata, closing, name, rest, plain] = token;
    if (cdata !== undefined) top().children.push(cdata);
    else if (plain !== undefined) top().children.push(decode(plain));
    else if (name !== undefined) {
      const tag = name.toLowerCase();
      if (closing) {
        const at = stack.map((el) => el.name).lastIndexOf(tag);
        if (at > 0) stack.length = at;
        continue;
      }
      const attrs: Record<string, string> = {};
      for (const [, key = "", dq, sq] of (rest ?? "").matchAll(ATTR))
        attrs[key.toLowerCase()] = decode(dq ?? sq ?? "");
      const el: El = { name: tag, attrs, children: [] };
      top().children.push(el);
      if (!VOID.has(tag) && !(rest ?? "").trimEnd().endsWith("/")) stack.push(el);
    }
  }
  return root.children;
}

export const isEl = (node: Node | undefined): node is El => typeof node === "object";
/** Child elements named `name`. */
export const kids = (el: El, name: string): El[] =>
  el.children.filter((child): child is El => isEl(child) && child.name === name);
/** All text below a node, markup dropped. */
export const textOf = (node: Node): string =>
  isEl(node) ? node.children.map(textOf).join("") : node;
/** The value of a macro's `<ac:parameter ac:name="...">`. */
export const param = (macro: El, name: string): string =>
  textOf(kids(macro, "ac:parameter").find((entry) => entry.attrs["ac:name"] === name) ?? "");
