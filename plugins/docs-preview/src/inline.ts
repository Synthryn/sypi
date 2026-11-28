/** A link, an image or an HTML anchor found inside one run of Markdown text. */
export interface Link {
  /** The destination as written (entities decoded). */
  readonly target: string;
  /** What the person reads: the link text, or an image's alt text. */
  label: string;
  readonly image: boolean;
  /** Offset of the link in the scanned text, to find its line. */
  readonly at: number;
}

export interface Inline {
  /** Text without Markdown marks; a link is followed by MARK, its index in `links` and MARK. */
  readonly plain: string;
  readonly links: Link[];
}

export type Refs = ReadonlyMap<string, string>;
export const MARK = "\uE000";
/** Every mark in a text with links. */
export const MARKS = /\uE000\d+\uE000/gu;

export const refKey = (text: string) => text.trim().replace(/\s+/gu, " ").toLowerCase();

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
export const decodeEntities = (text: string) =>
  text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/giu, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : +name.slice(1);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });

const attribute = (attributes: string, name: string): string | undefined => {
  const found = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    "iu",
  ).exec(attributes);
  const value = found?.[1] ?? found?.[2] ?? found?.[3];
  return value === undefined ? undefined : decodeEntities(value);
};

/** The index of the bracket closing the one at `open`, or -1. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    const char = text[at];
    if (char === "\\") at++;
    else if (char === "[") depth++;
    else if (char === "]" && --depth === 0) return at;
  }
  return -1;
}

/** `(destination "title")` starting at `open`: the destination and the index after `)`. */
function destination(text: string, open: number): { target: string; end: number } | undefined {
  let at = open + 1;
  while (/\s/u.test(text[at] ?? "x")) at++;
  let target = "";
  if (text[at] === "<") {
    const end = text.indexOf(">", at);
    if (end < 0 || text.slice(at, end).includes("\n")) return undefined;
    target = text.slice(at + 1, end);
    at = end + 1;
  } else {
    let depth = 0;
    for (; at < text.length; at++) {
      const char = text[at] as string;
      if (char === "\\" && at + 1 < text.length) {
        target += text[++at];
        continue;
      }
      if (/\s/u.test(char)) break;
      if (char === "(") depth++;
      else if (char === ")" && depth-- === 0) {
        depth = -1;
        break;
      }
      target += char;
    }
    if (depth < 0) return { target, end: at + 1 };
  }
  while (/\s/u.test(text[at] ?? "x")) at++;
  const quote = text[at];
  if (quote === '"' || quote === "'" || quote === "(") {
    const stop = quote === "(" ? ")" : quote;
    const end = text.indexOf(stop, at + 1);
    if (end < 0) return undefined;
    at = end + 1;
    while (/\s/u.test(text[at] ?? "x")) at++;
  }
  return text[at] === ")" ? { target, end: at + 1 } : undefined;
}

const alnum = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
const TRAIL = /[.,;:!?'"*_~]+$/u;

function bareUrl(text: string, at: number): string | undefined {
  if (alnum(text[at - 1])) return undefined;
  const found = /^https?:\/\/[^\s<>\]]+/iu.exec(text.slice(at));
  if (!found) return undefined;
  let url = found[0].replace(TRAIL, "");
  while (url.endsWith(")") && url.split("(").length < url.split(")").length) url = url.slice(0, -1);
  return url.length > 8 ? url : undefined;
}

/** Strips the marks off a run of Markdown text and finds its links, images and HTML anchors. */
export function scanInline(text: string, refs: Refs, bare = true): Inline {
  const links: Link[] = [];
  let plain = "";
  let open = -1;
  let openFrom = 0;
  const add = (link: Link): string => `${MARK}${links.push(link) - 1}${MARK}`;
  /** Adds the links found inside a label, their markers renumbered after the ones already held. */
  const nest = (inner: Inline, from: number): string => {
    const base = links.length;
    for (const link of inner.links) links.push({ ...link, at: link.at + from });
    return inner.plain.replace(
      /\uE000(\d+)\uE000/gu,
      (_, index: string) => `${MARK}${base + +index}${MARK}`,
    );
  };
  const bracket = (from: number, image: boolean): number => {
    const end = closing(text, from);
    if (end < 0) return -1;
    const inner = text.slice(from + 1, end);
    let target: string | undefined;
    let after = end + 1;
    if (text[after] === "(") {
      const given = destination(text, after);
      if (given) [target, after] = [given.target, given.end];
    } else if (text[after] === "[") {
      const close = text.indexOf("]", after);
      if (close > after) {
        const name = text.slice(after + 1, close);
        target = refs.get(refKey(name === "" ? inner : name));
        if (target !== undefined) after = close + 1;
      }
    } else target = refs.get(refKey(inner));
    if (target === undefined) return -1;
    const parsed = scanInline(inner, refs, false);
    const label = parsed.plain.replace(/\uE000\d+\uE000/gu, "");
    const index = links.length;
    links.push({ target: decodeEntities(target), label, image, at: from - (image ? 1 : 0) });
    const body = nest(parsed, from + 1);
    plain += `${body}${MARK}${index}${MARK}`;
    return after;
  };
  for (let at = 0; at < text.length;) {
    const char = text[at] as string;
    if (char === "\\" && /[!-/:-@[-`{-~]/u.test(text[at + 1] ?? "")) {
      plain += text[at + 1];
      at += 2;
    } else if (char === "`") {
      const run = /^`+/u.exec(text.slice(at))?.[0] ?? "`";
      let end = text.indexOf(run, at + run.length);
      while (end >= 0 && text[end + run.length] === "`")
        end = text.indexOf(run, end + run.length + 1);
      if (end < 0) {
        plain += run;
        at += run.length;
      } else {
        const code = text.slice(at + run.length, end).replace(/\n/gu, " ");
        plain +=
          code.length > 2 && code.startsWith(" ") && code.endsWith(" ") ? code.slice(1, -1) : code;
        at = end + run.length;
      }
    } else if (char === "[" || (char === "!" && text[at + 1] === "[")) {
      const image = char === "!";
      const end = bracket(at + (image ? 1 : 0), image);
      if (end >= 0) at = end;
      else {
        plain += char;
        at++;
      }
    } else if (char === "<") {
      at = angle(at);
    } else if (char === "h" && bare && bareUrl(text, at) !== undefined) {
      const url = bareUrl(text, at) as string;
      plain += `${url}${add({ target: url, label: url, image: false, at })}`;
      at += url.length;
    } else if (char === "*" || (char === "~" && text[at + 1] === "~")) {
      at += char === "~" ? 2 : 1;
    } else if (char === "_" && !(alnum(text[at - 1]) && alnum(text[at + 1]))) {
      at++;
    } else {
      plain += char === "\n" ? " " : char;
      at++;
    }
  }
  return { plain: decodeEntities(plain), links };

  /** What `<` starts: a comment, an autolink or an HTML tag (an `a` or `img` carries a link). Returns the index after it. */
  function angle(at: number): number {
    if (text.startsWith("<!--", at)) {
      const end = text.indexOf("-->", at + 4);
      return end < 0 ? text.length : end + 3;
    }
    const auto = /^<([a-z][a-z0-9+.-]{1,31}:[^\s<>]*)>/iu.exec(text.slice(at));
    if (auto) {
      plain += `${auto[1]}${add({ target: auto[1] as string, label: auto[1] as string, image: false, at })}`;
      return at + auto[0].length;
    }
    const tag = /^<(\/?)([a-z][a-z0-9-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/iu.exec(text.slice(at));
    if (!tag) {
      plain += "<";
      return at + 1;
    }
    const name = (tag[2] as string).toLowerCase();
    const attributes = tag[3] as string;
    if (name === "br") plain += " ";
    else if (name === "a" && tag[1] === "") {
      const href = attribute(attributes, "href");
      if (href !== undefined) {
        links.push({ target: href, label: "", image: false, at });
        open = links.length - 1;
        openFrom = plain.length;
      }
    } else if (name === "a" && open >= 0) {
      const link = links[open] as Link;
      link.label = plain.slice(openFrom).replace(/\uE000\d+\uE000/gu, "");
      plain += `${MARK}${open}${MARK}`;
      open = -1;
    } else if (name === "img") {
      const src = attribute(attributes, "src");
      const alt = attribute(attributes, "alt") ?? "";
      plain +=
        src === undefined ? alt : `${alt}${add({ target: src, label: alt, image: true, at })}`;
    }
    return at + tag[0].length;
  }
}
