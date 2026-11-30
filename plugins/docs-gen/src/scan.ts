import { extname } from "node:path";
import type { Language } from "./config.ts";

export type Kind =
  | "function"
  | "method"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "struct"
  | "trait"
  | "const"
  | "var"
  | "module";

export interface Param {
  readonly name: string;
  /** The declared type, empty when there is none. */
  readonly type: string;
}

/** A declaration the language lets others use, and whether a doc comment already sits on it. */
export interface Sym {
  readonly name: string;
  readonly kind: Kind;
  readonly language: Language;
  /** 1-based line of the declaration. */
  readonly line: number;
  /** 1-based line a new comment goes before (above decorators and attributes; below a Python signature). */
  readonly at: number;
  /** What the comment's lines start with. */
  readonly indent: string;
  readonly params: readonly Param[];
  /** The return type; empty when the function returns something of unknown type; null when it returns nothing. */
  readonly returns: string | null;
  readonly documented: boolean;
  /** The declaration as one trimmed line. */
  readonly signature: string;
}

const EXTENSIONS: Readonly<Record<string, Language>> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
};

/** The language of a source file by its name, or undefined for anything else (and for declaration and test files). */
export function languageOf(path: string): Language | undefined {
  const language = EXTENSIONS[extname(path).toLowerCase()];
  if (language === undefined) return undefined;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (/\.d\.[cm]?ts$/u.test(name) || /\.(test|spec)\.[cm]?[jt]sx?$/u.test(name)) return undefined;
  if (name.endsWith("_test.go") || /^test_.*\.py$|_test\.py$|^conftest\.py$/u.test(name))
    return undefined;
  return language;
}

export const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
const squash = (value: string) => value.replace(/\s+/gu, " ").trim();

/** The index of the bracket closing the one at `open`, or -1. Strings are not understood: signatures hold few. */
function closing(text: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">" };
  const want = pairs[text[open] ?? ""];
  if (want === undefined) return -1;
  const opener = text[open] as string;
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    const c = text[at];
    if (opener === "<" && c === "=" && text[at + 1] === ">") {
      at++;
      continue;
    }
    if (opener === "<" && c === "-" && text[at + 1] === ">") {
      at++;
      continue;
    }
    if (c === opener) depth++;
    else if (c === want && --depth === 0) return at;
  }
  return -1;
}

/** `text` split at the commas that are not inside brackets. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; at++) {
    const c = text[at];
    if ("([{<".includes(c as string)) depth++;
    else if (c === ">" && text[at - 1] === "=") continue;
    else if (c === ">" && text[at - 1] === "-") continue;
    else if (")]}>".includes(c as string)) depth = Math.max(0, depth - 1);
    else if (c === "," && depth === 0) {
      parts.push(text.slice(from, at));
      from = at + 1;
    }
  }
  parts.push(text.slice(from));
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** The lines from `from` on, joined, up to the line where the brackets opened first balance (at most 40 lines). */
function gather(lines: readonly string[], from: number): { text: string; end: number } {
  let text = "";
  let depth = 0;
  let opened = false;
  for (let at = from; at < Math.min(lines.length, from + 40); at++) {
    const line = (lines[at] as string).replace(/\r$/u, "");
    text += `${at === from ? "" : "\n"}${line}`;
    for (const c of line)
      if (c === "(") {
        depth++;
        opened = true;
      } else if (c === ")") depth--;
    if (opened && depth <= 0) return { text, end: at };
  }
  return { text, end: Math.min(lines.length, from + 40) - 1 };
}

/** The text inside the first parenthesis after `from` in `text` (skipping a generic list) and what follows it. */
function parens(text: string, from: number): { inside: string; after: string } | undefined {
  let at = text.indexOf("(", from);
  const angle = text.indexOf("<", from);
  if (angle >= 0 && (at < 0 || angle < at)) {
    const end = closing(text, angle);
    if (end < 0) return undefined;
    at = text.indexOf("(", end);
  }
  if (at < 0) return undefined;
  const end = closing(text, at);
  if (end < 0) return undefined;
  return { inside: text.slice(at + 1, end), after: text.slice(end + 1) };
}

const blockDocAbove = (lines: readonly string[], at: number): boolean => {
  const prev = (lines[at - 1] ?? "").trim();
  if (!prev.endsWith("*/")) return false;
  for (let k = at - 1; k >= 0; k--) {
    const line = (lines[k] as string).trim();
    if (line.startsWith("/**")) return true;
    if (line.startsWith("/*")) return false;
  }
  return false;
};

// ---------------------------------------------------------------- TypeScript and JavaScript

const NOTHING = /^(void|never|undefined|Promise<\s*(void|undefined|never)\s*>)$/u;

function tsParams(inside: string): Param[] {
  const out: Param[] = [];
  for (const part of splitTop(inside)) {
    const bare = part
      .replace(/^(?:@\w+(?:\([^)]*\))?\s*)+/u, "")
      .replace(/^(?:(?:public|private|protected|readonly|override)\s+)+/u, "");
    if (bare.startsWith("this:") || bare.startsWith("this ")) continue;
    if (bare.startsWith("{")) out.push({ name: "options", type: tsType(bare) });
    else if (bare.startsWith("[")) out.push({ name: "values", type: tsType(bare) });
    else {
      const m = /^(?:\.\.\.)?([\w$]+)\??\s*(?::\s*([\s\S]*?))?\s*(?:=[\s\S]*)?$/u.exec(bare);
      if (m) out.push({ name: m[1] as string, type: squash(m[2] ?? "") });
    }
  }
  return out;
}
/** The annotation of a destructured parameter: what follows its closing brace. */
function tsType(part: string): string {
  const end = closing(part, 0);
  const m = end < 0 ? null : /^\s*:\s*([\s\S]*?)\s*(?:=[\s\S]*)?$/u.exec(part.slice(end + 1));
  return squash(m?.[1] ?? "");
}

function tsReturns(after: string, lines: readonly string[], from: number): string | null {
  const m = /^\s*:\s*([\s\S]+?)\s*(?:\{|=>|;|$)/u.exec(after);
  if (m) {
    const type = squash(m[1] as string);
    return NOTHING.test(type) ? null : type;
  }
  if (/^\s*=>/u.test(after) && !/^\s*=>\s*\{/u.test(after)) return "";
  for (let k = from + 1; k < Math.min(lines.length, from + 400); k++) {
    const line = lines[k] as string;
    if (line.startsWith("}")) break;
    if (/^\s*return\s+[^\s;]/u.test(line)) return "";
  }
  return null;
}

function scanScript(lines: readonly string[], language: Language): Sym[] {
  const out: Sym[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).replace(/\r$/u, "");
    if (!line.startsWith("export")) continue;
    let name = "";
    let kind: Kind | undefined;
    let params: Param[] = [];
    let returns: string | null = null;
    let m: RegExpExecArray | null;
    if (
      (m = /^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([\w$]*)/u.exec(
        line,
      ))
    ) {
      name = (m[1] as string) || "default";
      kind = "function";
      const { text, end } = gather(lines, i);
      const found = parens(text, m[0].length);
      if (found) {
        params = tsParams(found.inside);
        returns = tsReturns(found.after, lines, end);
      }
    } else if (
      (m = /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([\w$]+)/u.exec(line))
    ) {
      name = m[1] as string;
      kind = "class";
    } else if ((m = /^export\s+(?:declare\s+)?interface\s+([\w$]+)/u.exec(line))) {
      name = m[1] as string;
      kind = "interface";
    } else if ((m = /^export\s+(?:declare\s+)?type\s+([\w$]+)/u.exec(line))) {
      name = m[1] as string;
      kind = "type";
    } else if ((m = /^export\s+(?:declare\s+)?(?:const\s+)?enum\s+([\w$]+)/u.exec(line))) {
      name = m[1] as string;
      kind = "enum";
    } else if ((m = /^export\s+(?:declare\s+)?(const|let|var)\s+([\w$]+)/u.exec(line))) {
      name = m[2] as string;
      kind = "const";
      const { text, end } = gather(lines, i);
      const eq = /=(?![=>])/u.exec(text.slice(m[0].length));
      const rest = eq ? text.slice(m[0].length + eq.index + 1) : "";
      if (/^\s*(?:async\s+)?(?:\(|<)/u.test(rest) || /^\s*(?:async\s+)?function\b/u.test(rest)) {
        const found = parens(rest, 0);
        if (found) {
          kind = "function";
          params = tsParams(found.inside);
          returns = tsReturns(found.after, lines, end);
        }
      } else if (/^\s*(?:async\s+)?([\w$]+)\s*=>/u.test(rest)) {
        const one = /^\s*(?:async\s+)?([\w$]+)\s*=>/u.exec(rest);
        kind = "function";
        params = [{ name: one?.[1] as string, type: "" }];
        returns = /=>\s*\{/u.test(rest) ? tsReturns("", lines, end) : "";
      }
    }
    if (kind === undefined) continue;
    const key = `${kind === "function" ? "f" : "t"}:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let at = i;
    while (at > 0 && /^\s*@\w/u.test(lines[at - 1] as string)) at--;
    out.push({
      name,
      kind,
      language,
      line: i + 1,
      at: at + 1,
      indent: "",
      params,
      returns,
      documented: blockDocAbove(lines, at),
      signature: clip(squash(line), 120),
    });
  }
  return out;
}

// ---------------------------------------------------------------- Python

function scanPython(lines: readonly string[], includePrivate: boolean): Sym[] {
  const out: Sym[] = [];
  const stack: { indent: number; kind: "class" | "def"; open: boolean }[] = [];
  let quote = "";
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).replace(/\r$/u, "");
    if (quote !== "") {
      if (line.includes(quote)) quote = "";
      continue;
    }
    const triple = /("""|''')/u.exec(line);
    const m = /^(\s*)(async\s+def|def|class)\s+([A-Za-z_]\w*)/u.exec(line);
    if (!m) {
      if (triple && line.split(triple[1] as string).length % 2 === 0) quote = triple[1] as string;
      continue;
    }
    const n = (m[1] as string).length;
    while ((stack.at(-1)?.indent ?? -1) >= n) stack.pop();
    const parent = stack.at(-1);
    const isClass = m[2] === "class";
    const name = m[3] as string;
    const visible = includePrivate || !name.startsWith("_");
    const here = {
      indent: n,
      kind: isClass ? ("class" as const) : ("def" as const),
      open: visible,
    };
    const collect =
      visible && ((parent === undefined && n === 0) || (parent?.kind === "class" && parent.open));
    stack.push(here);
    if (!collect) {
      if (triple && line.split(triple[1] as string).length % 2 === 0) quote = triple[1] as string;
      continue;
    }
    // The signature runs to the first colon outside every bracket.
    let end = i;
    let col = -1;
    let depth = 0;
    let text = "";
    scan: for (let k = i; k < Math.min(lines.length, i + 40); k++) {
      const row = (lines[k] as string).replace(/\r$/u, "");
      text += `${k === i ? "" : "\n"}${row}`;
      for (let c = k === i ? m[0].length : 0; c < row.length; c++) {
        const ch = row[c] as string;
        if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) depth--;
        else if (ch === "#" && depth >= 0 && !/["']/u.test(row.slice(0, c))) break;
        else if (ch === ":" && depth === 0) {
          end = k;
          col = c;
          text = text.slice(0, text.length - row.length + c);
          break scan;
        }
      }
    }
    if (col < 0) continue;
    const tail = (lines[end] as string)
      .replace(/\r$/u, "")
      .slice(col + 1)
      .replace(/#.*$/u, "")
      .trim();
    if (tail !== "") continue; // `def f(): return 1` has no line to hold a docstring
    let body = end + 1;
    while (body < lines.length && /^\s*(#.*)?$/u.test(lines[body] as string)) body++;
    const first = (lines[body] ?? "").replace(/\r$/u, "");
    const bodyIndent = /^\s*/u.exec(first)?.[0] ?? "";
    const documented = /^\s*[rRuUbBfF]{0,2}("""|'''|"|')/u.test(first) && bodyIndent.length > n;
    const found = isClass ? undefined : parens(text, m[0].length);
    const params: Param[] = [];
    if (found)
      for (const part of splitTop(found.inside)) {
        const p = /^\*{0,2}([A-Za-z_]\w*)\s*(?::\s*([\s\S]*?))?\s*(?:=[\s\S]*)?$/u.exec(part);
        if (p && p[1] !== "self" && p[1] !== "cls")
          params.push({ name: p[1] as string, type: squash(p[2] ?? "") });
      }
    let returns: string | null = null;
    if (!isClass) {
      const ann = /->\s*([\s\S]+?)\s*$/u.exec(found?.after ?? "");
      if (ann) returns = squash(ann[1] as string) === "None" ? null : squash(ann[1] as string);
      else
        for (let k = end + 1; k < lines.length; k++) {
          const row = lines[k] as string;
          if (row.trim() === "") continue;
          if ((/^\s*/u.exec(row)?.[0].length ?? 0) <= n) break;
          if (/^\s*return\s+[^\s#]/u.test(row)) {
            returns = "";
            break;
          }
        }
    }
    out.push({
      name,
      kind: isClass ? "class" : parent?.kind === "class" ? "method" : "function",
      language: "python",
      line: i + 1,
      at: end + 2,
      indent: bodyIndent.length > n ? bodyIndent : `${m[1]}    `,
      params,
      returns,
      documented,
      signature: clip(squash(text), 120),
    });
  }
  return out;
}

// ---------------------------------------------------------------- Go

function goParams(inside: string): Param[] {
  const parts = splitTop(inside);
  if (!parts.some((part) => /\s/u.test(part))) return [];
  const out: Param[] = [];
  let pending: string[] = [];
  for (const part of parts) {
    const m = /^(\w+)\s+(?:\.\.\.)?([\s\S]+)$/u.exec(part);
    if (m) {
      for (const name of [...pending, m[1] as string])
        out.push({ name, type: squash(m[2] as string) });
      pending = [];
    } else if (/^\w+$/u.test(part)) pending.push(part);
  }
  return out;
}

function scanGo(lines: readonly string[], includePrivate: boolean): Sym[] {
  const out: Sym[] = [];
  const exported = (name: string) => includePrivate || /^\p{Lu}/u.test(name);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).replace(/\r$/u, "");
    let name = "";
    let kind: Kind | undefined;
    let params: Param[] = [];
    let m: RegExpExecArray | null;
    if (
      (m =
        /^func\s+(?:\(\s*(?:\w+\s+)?\*?\s*(\w+)(?:\[[^\]]*\])?\s*\)\s*)?([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/u.exec(
          line,
        ))
    ) {
      name = m[2] as string;
      if (!exported(name) || (m[1] !== undefined && !exported(m[1]))) continue;
      kind = m[1] === undefined ? "function" : "method";
      const { text } = gather(lines, i);
      const found = parens(text, m[0].length - 1);
      if (found) params = goParams(found.inside);
    } else if ((m = /^type\s+([A-Za-z_]\w*)(?:\[[^\]]*\])?\s+(struct|interface|\S+)/u.exec(line))) {
      name = m[1] as string;
      if (!exported(name)) continue;
      kind = m[2] === "struct" ? "struct" : m[2] === "interface" ? "interface" : "type";
    } else if ((m = /^(const|var)\s+([A-Za-z_]\w*)\s*[=\w[*]/u.exec(line))) {
      name = m[2] as string;
      if (!exported(name)) continue;
      kind = m[1] === "const" ? "const" : "var";
    }
    if (kind === undefined) continue;
    const prev = (lines[i - 1] ?? "").trim();
    out.push({
      name,
      kind,
      language: "go",
      line: i + 1,
      at: i + 1,
      indent: "",
      params,
      returns: null,
      documented: (prev.startsWith("//") && !prev.startsWith("//go:")) || blockDocAbove(lines, i),
      signature: clip(squash(line), 120),
    });
  }
  return out;
}

// ---------------------------------------------------------------- Rust

function scanRust(lines: readonly string[]): Sym[] {
  const out: Sym[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).replace(/\r$/u, "");
    const m =
      /^(\s*)pub\s+(?:(?:async|const|unsafe|extern(?:\s+"[^"]*")?)\s+)*(fn|struct|enum|trait|type|const|static|mod|union)\s+([A-Za-z_]\w*)/u.exec(
        line,
      );
    if (!m) continue;
    const word = m[2] as string;
    const kind: Kind =
      word === "fn"
        ? (m[1] as string) === ""
          ? "function"
          : "method"
        : word === "struct" || word === "union"
          ? "struct"
          : word === "static"
            ? "var"
            : word === "mod"
              ? "module"
              : (word as Kind);
    let params: Param[] = [];
    let returns: string | null = null;
    if (word === "fn") {
      const { text } = gather(lines, i);
      const found = parens(text, m[0].length);
      if (found) {
        for (const part of splitTop(found.inside)) {
          if (/^(?:&\s*(?:'\w+\s+)?(?:mut\s+)?|mut\s+)?self\b/u.test(part)) continue;
          const p = /^(?:mut\s+)?([A-Za-z_]\w*)\s*:\s*([\s\S]+)$/u.exec(part);
          if (p) params.push({ name: p[1] as string, type: squash(p[2] as string) });
        }
        const r = /^\s*->\s*([\s\S]+?)\s*(?:\{|where\b|;|$)/u.exec(found.after);
        const type = r ? squash(r[1] as string) : "";
        returns = type === "" || type === "()" ? null : type;
      }
    }
    let at = i;
    while (at > 0 && /^\s*#\[/u.test(lines[at - 1] as string)) at--;
    let documented = false;
    for (let k = at; k <= i; k++) if (/^\s*#\[doc\b/u.test(lines[k] as string)) documented = true;
    const prev = (lines[at - 1] ?? "").trim();
    documented ||= prev.startsWith("///") || blockDocAbove(lines, at);
    out.push({
      name: m[3] as string,
      kind,
      language: "rust",
      line: i + 1,
      at: at + 1,
      indent: m[1] as string,
      params,
      returns,
      documented,
      signature: clip(squash(line), 120),
    });
  }
  return out;
}

/** Every declaration of a source file the language treats as public, documented or not. */
export function scan(language: Language, text: string, includePrivate = false): Sym[] {
  const lines = text.split("\n");
  switch (language) {
    case "typescript":
    case "javascript":
      return scanScript(lines, language);
    case "python":
      return scanPython(lines, includePrivate);
    case "go":
      return scanGo(lines, includePrivate);
    case "rust":
      return scanRust(lines);
  }
}
