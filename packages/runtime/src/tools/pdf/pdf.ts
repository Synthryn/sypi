import { Reader, decodeStream, isDict, isName, type Dict, type Ref, type V } from "./syntax.ts";
import { extractText, type Fonts } from "./text.ts";

/** A file that is not a readable PDF (wrong format, encrypted, damaged); answered to the model, not thrown past the tool. */
export class PdfError extends Error {}

interface PdfObject {
  readonly value: V;
  readonly raw?: string;
}

export interface Pdf {
  readonly version: string;
  readonly pages: readonly Dict[];
  readonly info: ReadonlyMap<string, string>;
  text(index: number): string;
}

const isRef = (v: V | undefined): v is Ref =>
  typeof v === "object" && v !== null && !Array.isArray(v) && v.t === "r";

function textString(raw: string): string {
  if (raw.startsWith("\xfe\xff")) {
    const bytes = Buffer.from(raw.slice(2), "latin1");
    return new TextDecoder("utf-16be").decode(bytes);
  }
  return raw;
}

export function openPdf(file: Buffer): Pdf {
  const s = file.toString("latin1");
  const header = /%PDF-(\d\.\d)/u.exec(s.slice(0, 1024));
  if (!header) throw new PdfError("Not a PDF file (missing %PDF header)");
  if (/\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/u.test(s))
    throw new PdfError("Encrypted PDFs are not supported");
  const objects = new Map<number, PdfObject>();
  const scan = /(\d+)\s+(\d+)\s+obj\b/gu;
  for (let m = scan.exec(s); m; m = scan.exec(s)) {
    const reader = new Reader(s, m.index + m[0].length);
    let value: V | undefined;
    try {
      value = reader.value();
    } catch {
      continue;
    }
    if (value === undefined) continue;
    let raw: string | undefined;
    reader.skip();
    if (isDict(value) && s.startsWith("stream", reader.i)) {
      let start = reader.i + 6;
      if (s[start] === "\r") start++;
      if (s[start] === "\n") start++;
      let end = s.indexOf("endstream", start);
      if (end < 0) end = s.length;
      raw = s.slice(start, end).replace(/\r?\n$/u, "");
      scan.lastIndex = end;
    }
    objects.set(Number(m[1]), raw === undefined ? { value } : { value, raw });
  }
  const get = (v: V | undefined): V | undefined => {
    let cur = v;
    for (let k = 0; isRef(cur) && k < 16; k++) cur = objects.get(cur.n)?.value;
    return isRef(cur) ? undefined : cur;
  };
  const decode = (dict: Dict, raw: string): string | undefined => {
    const filter = get(dict.m.get("Filter"));
    const names = (Array.isArray(filter) ? filter : filter === undefined ? [] : [filter]).flatMap(
      (f) => {
        const n = get(f);
        return isName(n) ? [n.v] : [];
      },
    );
    return decodeStream(raw, names);
  };
  const streamOf = (v: V | undefined): string | undefined => {
    const object = isRef(v) ? objects.get(v.n) : undefined;
    const dict = get(v);
    return object?.raw === undefined || !isDict(dict) ? undefined : decode(dict, object.raw);
  };
  // Object streams (PDF 1.5+) hold most objects of modern files.
  for (const object of objects.values()) {
    if (!isDict(object.value) || !isName(object.value.m.get("Type"), "ObjStm")) continue;
    const data = object.raw === undefined ? undefined : decode(object.value, object.raw);
    const count = object.value.m.get("N");
    const first = object.value.m.get("First");
    if (data === undefined || typeof count !== "number" || typeof first !== "number") continue;
    const index = new Reader(data, 0, true);
    for (let k = 0; k < Math.min(count, 100000); k++) {
      const n = index.value();
      const offset = index.value();
      if (typeof n !== "number" || typeof offset !== "number") break;
      const body = new Reader(data, first + offset);
      const value = body.value();
      if (value !== undefined && !objects.has(n)) objects.set(n, { value });
    }
  }
  const pages: Dict[] = [];
  const inherited = new Map<Dict, Dict | undefined>();
  const visit = (node: V | undefined, resources: Dict | undefined, depth: number, seen: Set<V>) => {
    const dict = get(node);
    if (!isDict(dict) || depth > 64 || seen.has(dict)) return;
    seen.add(dict);
    const own = get(dict.m.get("Resources"));
    const here = isDict(own) ? own : resources;
    const kids = get(dict.m.get("Kids"));
    if (Array.isArray(kids)) for (const kid of kids) visit(kid, here, depth + 1, seen);
    else if (!isName(dict.m.get("Type"), "Pages")) {
      pages.push(dict);
      inherited.set(dict, here);
    }
  };
  const catalog = [...objects.values()]
    .toReversed()
    .find((o) => isDict(o.value) && isName(o.value.m.get("Type"), "Catalog"));
  if (isDict(catalog?.value)) visit(catalog.value.m.get("Pages"), undefined, 0, new Set());
  if (pages.length === 0)
    for (const [, object] of [...objects].toSorted((a, b) => a[0] - b[0]))
      if (isDict(object.value) && isName(object.value.m.get("Type"), "Page")) {
        pages.push(object.value);
        const own = get(object.value.m.get("Resources"));
        inherited.set(object.value, isDict(own) ? own : undefined);
      }
  if (pages.length === 0) throw new PdfError("No pages found; the PDF may be damaged");

  const info = new Map<string, string>();
  const infoRef = [...s.matchAll(/\/Info\s+(\d+)\s+\d+\s+R/gu)].at(-1);
  const infoDict = infoRef ? get({ t: "r", n: Number(infoRef[1]) }) : undefined;
  if (isDict(infoDict))
    for (const key of [
      "Title",
      "Author",
      "Subject",
      "Keywords",
      "Creator",
      "Producer",
      "CreationDate",
      "ModDate",
    ]) {
      const value = get(infoDict.m.get(key));
      if (typeof value === "object" && value !== null && !Array.isArray(value) && value.t === "s")
        info.set(key, textString(value.v).slice(0, 500));
    }

  const fontCache = new Map<number, Fonts[string]>();
  const fontsFor = (resources: Dict | undefined): Fonts => {
    const table = get(resources?.m.get("Font"));
    const out: Fonts = {};
    if (!isDict(table)) return out;
    for (const [name, ref] of table.m) {
      const cached = isRef(ref) ? fontCache.get(ref.n) : undefined;
      if (cached) {
        out[name] = cached;
        continue;
      }
      const font = get(ref);
      if (!isDict(font)) continue;
      const subtype = get(font.m.get("Subtype"));
      const cmap = streamOf(font.m.get("ToUnicode"));
      const built = {
        map: cmap === undefined ? undefined : parseCMap(cmap),
        wide: isName(subtype, "Type0"),
      };
      out[name] = built;
      if (isRef(ref)) fontCache.set(ref.n, built);
    }
    return out;
  };
  const contentOf = (dict: Dict): string => {
    const contents = get(dict.m.get("Contents"));
    const parts = Array.isArray(contents)
      ? contents
      : contents === undefined
        ? []
        : [dict.m.get("Contents")];
    return parts.map((part) => streamOf(part) ?? "").join("\n");
  };
  return {
    version: header[1] ?? "",
    pages,
    info,
    text(index) {
      const page = pages[index];
      if (!page) throw new Error(`No page ${index + 1}`);
      const resources = inherited.get(page);
      const form = (name: string): { content: string; fonts: Fonts } | undefined => {
        const xobjects = get(resources?.m.get("XObject"));
        const ref = isDict(xobjects) ? xobjects.m.get(name) : undefined;
        const dict = get(ref);
        if (!isDict(dict) || !isName(get(dict.m.get("Subtype")), "Form")) return undefined;
        const own = get(dict.m.get("Resources"));
        return {
          content: streamOf(ref) ?? "",
          fonts: isDict(own) ? fontsFor(own) : fontsFor(resources),
        };
      };
      return extractText(contentOf(page), fontsFor(resources), form);
    },
  };
}

function unicode(hex: string): string {
  if (hex.length <= 2) return String.fromCharCode(Number.parseInt(hex, 16));
  let out = "";
  for (let k = 0; k + 4 <= hex.length; k += 4)
    out += String.fromCharCode(Number.parseInt(hex.slice(k, k + 4), 16));
  return out;
}

/** ToUnicode CMap: bfchar and bfrange sections only. */
function parseCMap(text: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const section of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/gu))
    for (const m of (section[1] ?? "").matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/gu))
      map.set(Number.parseInt(m[1] ?? "0", 16), unicode(m[2] ?? ""));
  for (const section of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/gu))
    for (const m of (section[1] ?? "").matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]+>|\[[^\]]*\])/gu,
    )) {
      const lo = Number.parseInt(m[1] ?? "0", 16);
      const hi = Math.min(Number.parseInt(m[2] ?? "0", 16), lo + 65535);
      const target = m[3] ?? "";
      if (target.startsWith("[")) {
        const items = [...target.matchAll(/<([0-9a-fA-F]+)>/gu)];
        for (let code = lo; code <= hi && code - lo < items.length; code++)
          map.set(code, unicode(items[code - lo]?.[1] ?? ""));
      } else {
        const base = target.slice(1, -1);
        const start = Number.parseInt(base, 16);
        for (let code = lo; code <= hi; code++)
          map.set(code, base.length <= 4 ? String.fromCharCode(start + code - lo) : unicode(base));
      }
    }
  return map;
}
