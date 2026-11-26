import { inflateSync, constants } from "node:zlib";

export interface Name {
  readonly t: "n";
  readonly v: string;
}
export interface Str {
  readonly t: "s";
  readonly v: string;
}
export interface Ref {
  readonly t: "r";
  readonly n: number;
}
export interface Op {
  readonly t: "o";
  readonly v: string;
}
export interface Dict {
  readonly t: "d";
  readonly m: Map<string, V>;
}
export type V = number | boolean | null | Name | Str | Ref | Op | Dict | V[];

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set("()<>[]{}/%".split("").map((c) => c.charCodeAt(0)));
const MAX_DEPTH = 64;

/** Tokenizer/parser over a latin1 string; the same grammar serves file objects and content streams. */
export class Reader {
  readonly s: string;
  i: number;
  private readonly content: boolean;

  constructor(s: string, i = 0, content = false) {
    this.s = s;
    this.i = i;
    this.content = content;
  }

  skip(): void {
    for (;;) {
      const c = this.s.charCodeAt(this.i);
      if (WS.has(c)) this.i++;
      else if (c === 37) {
        while (this.i < this.s.length && ![10, 13].includes(this.s.charCodeAt(this.i))) this.i++;
      } else return;
    }
  }

  atEnd(): boolean {
    this.skip();
    return this.i >= this.s.length;
  }

  /** The next value, or `undefined` at a stray closer / end of input. */
  value(depth = 0): V | undefined {
    if (depth > MAX_DEPTH) throw new Error("PDF nesting too deep");
    this.skip();
    const { s } = this;
    const c = s[this.i];
    if (c === undefined) return undefined;
    if (c === "/") return this.name();
    if (c === "(") return this.string();
    if (c === "<") {
      if (s[this.i + 1] === "<") return this.dict(depth);
      return this.hex();
    }
    if (c === "[") {
      this.i++;
      const items: V[] = [];
      for (;;) {
        this.skip();
        if (this.i >= s.length) return items;
        if (s[this.i] === "]") {
          this.i++;
          return items;
        }
        const item = this.value(depth + 1);
        if (item === undefined) this.i++;
        else items.push(item);
      }
    }
    if (c === "]" || c === ">" || c === ")" || c === "{" || c === "}") return undefined;
    return this.word();
  }

  private dict(depth: number): Dict {
    this.i += 2;
    const m = new Map<string, V>();
    for (;;) {
      this.skip();
      if (this.i >= this.s.length) break;
      if (this.s.startsWith(">>", this.i)) {
        this.i += 2;
        break;
      }
      const key = this.value(depth + 1);
      if (key === undefined) {
        this.i++;
        continue;
      }
      if (typeof key !== "object" || key === null || Array.isArray(key) || key.t !== "n") continue;
      const v = this.value(depth + 1);
      if (v !== undefined) m.set(key.v, v);
    }
    return { t: "d", m };
  }

  private name(): Name {
    let j = this.i + 1;
    let out = "";
    while (j < this.s.length) {
      const code = this.s.charCodeAt(j);
      if (WS.has(code) || DELIM.has(code)) break;
      const hex = this.s[j] === "#" ? this.s.slice(j + 1, j + 3) : "";
      if (/^[0-9a-fA-F]{2}$/u.test(hex)) {
        out += String.fromCharCode(Number.parseInt(hex, 16));
        j += 3;
      } else out += this.s[j++];
    }
    this.i = j;
    return { t: "n", v: out };
  }

  private string(): Str {
    let depth = 1;
    let out = "";
    let j = this.i + 1;
    while (j < this.s.length && depth > 0) {
      const ch = this.s[j++] as string;
      if (ch === "\\") {
        const e = this.s[j++] ?? "";
        const simple: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
        if (e in simple) out += simple[e];
        else if (/[0-7]/u.test(e)) {
          let oct = e;
          while (oct.length < 3 && /[0-7]/u.test(this.s[j] ?? "")) oct += this.s[j++];
          out += String.fromCharCode(Number.parseInt(oct, 8) & 255);
        } else if (e === "\r") {
          if (this.s[j] === "\n") j++;
        } else if (e !== "\n") out += e;
      } else if (ch === "(") {
        depth++;
        out += ch;
      } else if (ch === ")") {
        if (--depth > 0) out += ch;
      } else out += ch;
    }
    this.i = j;
    return { t: "s", v: out };
  }

  private hex(): Str {
    const end = this.s.indexOf(">", this.i);
    const raw = this.s
      .slice(this.i + 1, end < 0 ? this.s.length : end)
      .replace(/[^0-9a-fA-F]/gu, "");
    this.i = end < 0 ? this.s.length : end + 1;
    const even = raw.length % 2 === 1 ? `${raw}0` : raw;
    let out = "";
    for (let k = 0; k < even.length; k += 2)
      out += String.fromCharCode(Number.parseInt(even.slice(k, k + 2), 16));
    return { t: "s", v: out };
  }

  private word(): V {
    const start = this.i;
    while (
      this.i < this.s.length &&
      !WS.has(this.s.charCodeAt(this.i)) &&
      !DELIM.has(this.s.charCodeAt(this.i))
    )
      this.i++;
    if (this.i === start) {
      this.i++;
      return { t: "o", v: this.s[start] ?? "" };
    }
    const text = this.s.slice(start, this.i);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(text)) {
      const num = Number(text);
      if (!this.content && /^\d+$/u.test(text)) {
        const ref = /^\s+(\d+)\s+R(?![^\s/<>[\](){}%])/u.exec(this.s.slice(this.i, this.i + 24));
        if (ref) {
          this.i += ref[0].length;
          return { t: "r", n: num };
        }
      }
      return num;
    }
    if (text === "true") return true;
    if (text === "false") return false;
    if (text === "null") return null;
    return { t: "o", v: text };
  }
}

export const isDict = (v: V | undefined): v is Dict =>
  typeof v === "object" && v !== null && !Array.isArray(v) && v.t === "d";
export const isName = (v: V | undefined, name?: string): v is Name =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  v.t === "n" &&
  (!name || v.v === name);

const MAX_STREAM = 64 * 1024 * 1024;

function ascii85(data: string): string {
  const body = data.replace(/\s+/gu, "").replace(/^<~/u, "");
  const end = body.indexOf("~>");
  const text = end < 0 ? body : body.slice(0, end);
  const out: number[] = [];
  let group: number[] = [];
  const flush = (n: number) => {
    let value = 0;
    for (let k = 0; k < 5; k++) value = value * 85 + (group[k] ?? 84);
    for (let k = 0; k < n; k++) out.push(Math.floor(value / 256 ** (3 - k)) & 255);
  };
  for (const ch of text) {
    if (ch === "z" && group.length === 0) out.push(0, 0, 0, 0);
    else {
      group.push(ch.charCodeAt(0) - 33);
      if (group.length === 5) {
        flush(4);
        group = [];
      }
    }
  }
  if (group.length > 1) flush(group.length - 1);
  return Buffer.from(out).toString("latin1");
}

/** Decodes the filters of a stream; unsupported filters (LZW, images) yield `undefined` so text extraction skips them. */
export function decodeStream(raw: string, filters: readonly string[]): string | undefined {
  let data = raw;
  for (const filter of filters) {
    if (filter === "FlateDecode" || filter === "Fl") {
      const input = Buffer.from(data, "latin1");
      try {
        data = inflateSync(input, { maxOutputLength: MAX_STREAM }).toString("latin1");
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE")
          throw new Error("PDF stream too large", { cause: error });
        try {
          data = inflateSync(input, {
            finishFlush: constants.Z_SYNC_FLUSH,
            maxOutputLength: MAX_STREAM,
          }).toString("latin1");
        } catch {
          return undefined;
        }
      }
    } else if (filter === "ASCIIHexDecode" || filter === "AHx") {
      const digits = data.replace(/[^0-9a-fA-F]/gu, "");
      data = Buffer.from(digits.length % 2 ? `${digits}0` : digits, "hex").toString("latin1");
    } else if (filter === "ASCII85Decode" || filter === "A85") data = ascii85(data);
    else return undefined;
  }
  return data;
}
