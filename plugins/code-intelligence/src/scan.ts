/**
 * Declaration scanners for the languages the bundled TypeScript parser cannot read. Each one masks
 * comments and string literals (keeping every offset and line), then recognises declarations line by
 * line, tracking braces (or indentation for Python) to tell top-level items and members from code
 * inside bodies. They list signatures, not a full syntax tree: see the README for what that misses.
 */

export interface Symbol {
  kind: string;
  name: string;
  /** One-based line of the declaration. */
  line: number;
  /** The declaration up to its body, on one line. */
  signature: string;
  /** Nesting: 0 for top level, 1 for a member. */
  depth: number;
  exported: boolean;
}

/** Languages read by the scanners here, with the extensions each one owns. */
export const SCANNED: Record<string, readonly string[]> = {
  python: [".py", ".pyi"],
  go: [".go"],
  rust: [".rs"],
  java: [".java"],
  c: [".c", ".h"],
};

/** Every language `code.outline` can read; `outlineLanguages` names a subset. */
export const OUTLINE_LANGUAGES = ["typescript", "javascript", ...Object.keys(SCANNED)];

const SIGNATURE_CHARS = 160;

interface Lexical {
  line: string;
  block?: readonly [string, string];
  nested?: boolean;
  quotes: string;
  triple?: boolean;
  backtick?: boolean;
  rust?: boolean;
}
const LEXICAL: Record<string, Lexical> = {
  python: { line: "#", quotes: "\"'", triple: true },
  go: { line: "//", block: ["/*", "*/"], quotes: "\"'", backtick: true },
  rust: { line: "//", block: ["/*", "*/"], nested: true, quotes: '"', rust: true },
  java: { line: "//", block: ["/*", "*/"], quotes: "\"'", triple: true },
  c: { line: "//", block: ["/*", "*/"], quotes: "\"'" },
};
const RUST_CHAR = /^'(?:\\(?:u\{[0-9a-fA-F_]+\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/u;
const RUST_RAW = /^b?r(#*)"/u;

/** `text` with comments and string literals replaced by spaces; newlines and offsets are kept. */
function mask(text: string, lex: Lexical): string {
  const out = text.split("");
  const blank = (from: number, to: number) => {
    for (let at = from; at < to; at++) if (out[at] !== "\n") out[at] = " ";
  };
  const length = text.length;
  let at = 0;
  const skipTo = (marker: string, from: number): number => {
    const found = text.indexOf(marker, from);
    return found < 0 ? length : found + marker.length;
  };
  while (at < length) {
    const char = text[at] as string;
    if (text.startsWith(lex.line, at)) {
      const end = text.indexOf("\n", at);
      const stop = end < 0 ? length : end;
      blank(at, stop);
      at = stop;
    } else if (lex.block && text.startsWith(lex.block[0], at)) {
      let end = at + 2;
      let depth = 1;
      while (end < length && depth > 0) {
        if (lex.nested && text.startsWith(lex.block[0], end)) {
          depth++;
          end += 2;
        } else if (text.startsWith(lex.block[1], end)) {
          depth--;
          end += 2;
        } else end++;
      }
      blank(at, end);
      at = end;
    } else if (lex.rust && (char === "r" || char === "b") && !/\w/u.test(text[at - 1] ?? " ")) {
      const raw = RUST_RAW.exec(text.slice(at, at + 40));
      if (!raw) {
        at++;
        continue;
      }
      const end = skipTo(`"${raw[1] ?? ""}`, at + raw[0].length);
      blank(at, end);
      at = end;
    } else if (
      lex.triple &&
      (char === '"' || char === "'") &&
      text.startsWith(char.repeat(3), at)
    ) {
      const end = skipTo(char.repeat(3), at + 3);
      blank(at, end);
      at = end;
    } else if (lex.backtick && char === "`") {
      const end = skipTo("`", at + 1);
      blank(at, end);
      at = end;
    } else if (lex.rust && char === "'") {
      const chr = RUST_CHAR.exec(text.slice(at, at + 12));
      if (chr) {
        blank(at, at + chr[0].length);
        at += chr[0].length;
      } else at++;
    } else if (lex.quotes.includes(char)) {
      let end = at + 1;
      while (end < length && text[end] !== char && text[end] !== "\n")
        end += text[end] === "\\" ? 2 : 1;
      end = Math.min(end + 1, length);
      blank(at, end);
      at = end;
    } else at++;
  }
  return out.join("");
}

const flat = (text: string) => text.replace(/\s+/gu, " ").trim();
const clip = (text: string) =>
  text.length > SIGNATURE_CHARS ? `${text.slice(0, SIGNATURE_CHARS)}…` : text;

/**
 * The declaration starting at line `from`, up to the first `stops` character of the masked text (or
 * through the line holding it), with the lines it spans. Gives up after `span` lines.
 */
function header(
  lines: readonly string[],
  code: readonly string[],
  from: number,
  stops: RegExp,
  span = 8,
): { text: string; masked: string; last: number } {
  let masked = "";
  let text = "";
  let last = from;
  for (; last < Math.min(lines.length, from + span); last++) {
    masked += `${code[last] ?? ""}\n`;
    text += `${lines[last] ?? ""}\n`;
    if (stops.test(code[last] ?? "")) break;
  }
  last = Math.min(last, lines.length - 1);
  const cut = masked.search(stops);
  return {
    text: flat(cut < 0 ? text : text.slice(0, cut)),
    masked: flat(cut < 0 ? masked : masked.slice(0, cut)),
    last,
  };
}

interface Declared {
  kind: string;
  name: string;
  exported: boolean;
  /** Opens a body whose members are listed (a type, impl or module). */
  container?: boolean;
  /** The line the signature ends on, when it spans several. */
  last?: number;
  signature?: string;
  /** Takes its name from the `} name;` that closes it (anonymous C typedefs). */
  closes?: boolean;
}
interface Place {
  depth: number;
  container: { kind: string; name: string } | undefined;
}
type Classify = (line: number, place: Place) => Declared | readonly Declared[] | undefined;
interface Open {
  body: number;
  kind: string;
  name: string;
  symbol: Symbol | undefined;
  closes: boolean;
}

/**
 * Walks masked lines tracking brace depth; `classify` is asked about a line only where a declaration
 * can stand: top level, or directly inside the body of a listed container.
 */
function scanBraces(
  lines: readonly string[],
  code: string[],
  classify: Classify,
  closing?: RegExp,
): Symbol[] {
  const out: Symbol[] = [];
  const stack: Open[] = [];
  let pending: Open | undefined;
  let level = 0;
  let skipUntil = -1;
  for (let at = 0; at < code.length; at++) {
    const row = code[at] ?? "";
    const top = stack.at(-1);
    if (at > skipUntil && level === (top?.body ?? 0) && !pending && row.trim() !== "") {
      const found = classify(at, { depth: stack.length, container: top });
      for (const item of found === undefined ? [] : Array.isArray(found) ? found : [found]) {
        const declared = item as Declared;
        const signature = clip(declared.signature ?? flat(lines[at] ?? ""));
        const symbol: Symbol = {
          kind: declared.kind,
          name: declared.name,
          line: at + 1,
          signature,
          depth: stack.length,
          exported: declared.exported,
        };
        out.push(symbol);
        if (declared.last !== undefined) skipUntil = Math.max(skipUntil, declared.last);
        if (declared.container)
          pending = {
            body: 0,
            kind: declared.kind,
            name: declared.name,
            symbol,
            closes: declared.closes === true,
          };
      }
    }
    for (const char of row) {
      if (char === "{") {
        level++;
        if (pending) {
          pending.body = level;
          stack.push(pending);
          pending = undefined;
        }
      } else if (char === "}") {
        level--;
        while ((stack.at(-1)?.body ?? 0) > level && stack.length > 0) {
          const closed = stack.pop() as Open;
          const name = closed.closes && closing ? closing.exec(row)?.[1] : undefined;
          if (closed.closes && closed.symbol) {
            if (name === undefined) out.splice(out.indexOf(closed.symbol), 1);
            else {
              closed.symbol.name = name;
              closed.symbol.signature = `typedef ${closed.kind} ${name}`;
            }
          }
        }
      } else if (char === ";") pending = undefined;
    }
  }
  return out;
}

const names = (list: string) => list.split(",").map((name) => name.trim());

/** Python: `def`, `async def` and `class` at the top level and in classes, and UPPER_CASE constants. */
function scanPython(lines: readonly string[], code: readonly string[]): Symbol[] {
  const out: Symbol[] = [];
  const stack: { indent: number; kind: string }[] = [];
  const DEF = /^(\s*)(?:async\s+def|def|class)\s+(\w+)/u;
  for (let at = 0; at < code.length; at++) {
    const row = code[at] ?? "";
    const indent = /^\s*/u.exec(row)?.[0].length ?? 0;
    const text = row.trim();
    if (text === "") continue;
    while (stack.length > 0 && (stack.at(-1) as { indent: number }).indent >= indent) stack.pop();
    const found = DEF.exec(row);
    if (found) {
      const isClass = /^\s*class\b/u.test(row);
      // Only classes at the top level or inside classes are listed; their functions' bodies are not.
      if (stack.every(({ kind }) => kind === "class")) {
        let depth = 0;
        let end = at;
        let masked = "";
        let source = "";
        for (; end < Math.min(code.length, at + 10); end++) {
          masked += `${code[end] ?? ""}\n`;
          source += `${lines[end] ?? ""}\n`;
          depth = 0;
          let colon = -1;
          for (let i = 0; i < masked.length && colon < 0; i++) {
            const char = masked[i];
            if ("([{".includes(char as string)) depth++;
            else if (")]}".includes(char as string)) depth--;
            else if (char === ":" && depth === 0) colon = i;
          }
          if (colon >= 0) {
            source = source.slice(0, colon);
            break;
          }
        }
        const name = found[2] as string;
        const inClass = stack.length > 0;
        out.push({
          kind: isClass ? "class" : inClass ? "method" : "function",
          name,
          line: at + 1,
          signature: clip(flat(source)),
          depth: stack.length,
          exported: !name.startsWith("_") || /^__\w+__$/u.test(name),
        });
      }
      stack.push({ indent, kind: isClass ? "class" : "function" });
      continue;
    }
    const constant = /^([A-Z][A-Z0-9_]*)\s*(?::[^=]+)?=(?!=)/u.exec(row);
    if (constant && stack.length === 0)
      out.push({
        kind: "const",
        name: constant[1] as string,
        line: at + 1,
        signature: clip(flat(lines[at] ?? "")),
        depth: 0,
        exported: true,
      });
  }
  return out;
}

const GO_EXPORTED = (name: string) => /^\p{Lu}/u.test(name);
function scanGo(lines: readonly string[], code: string[]): Symbol[] {
  let group: string | undefined;
  const type = (row: string, keyword: string): Declared | undefined => {
    const found = new RegExp(
      `^\\s*${keyword}\\s+(\\w+)(?:\\[[^\\]]*\\])?\\s*(struct|interface)?\\b`,
      "u",
    ).exec(row);
    if (!found) return undefined;
    const name = found[1] as string;
    const shape = found[2];
    return shape
      ? { kind: shape, name, exported: GO_EXPORTED(name), container: row.includes("{") }
      : { kind: "type", name, exported: GO_EXPORTED(name) };
  };
  return scanBraces(lines, code, (at, place) => {
    const row = code[at] as string;
    const inside = place.container;
    if (inside?.kind === "struct") {
      const field = /^\s*(\w+(?:\s*,\s*\w+)*)\s+[^\s/]/u.exec(row);
      return field
        ? names(field[1] as string).map((name) => ({
            kind: "property",
            name,
            exported: GO_EXPORTED(name),
          }))
        : undefined;
    }
    if (inside?.kind === "interface") {
      const method = /^\s*(\w+)\s*\(/u.exec(row);
      return method
        ? { kind: "method", name: method[1] as string, exported: GO_EXPORTED(method[1] as string) }
        : undefined;
    }
    if (inside) return undefined;
    if (group !== undefined) {
      if (/^\s*\)/u.test(row)) {
        group = undefined;
        return undefined;
      }
      if (group === "type") return type(row, "");
      const list = /^\s*(\w+(?:\s*,\s*\w+)*)/u.exec(row);
      return list
        ? names(list[1] as string)
            .filter((name) => name !== "_")
            .map((name) => ({ kind: group as string, name, exported: GO_EXPORTED(name) }))
        : undefined;
    }
    const grouped = /^(const|var|type)\s*\(\s*$/u.exec(row);
    if (grouped) {
      group = grouped[1];
      return undefined;
    }
    const fn = /^func\s+(?:\(([^)]*)\)\s*)?(\w+)\s*(?:\[[^\]]*\])?\s*\(/u.exec(row);
    if (fn) {
      const name = fn[2] as string;
      const head = header(lines, code, at, /\{|;/u);
      return {
        kind: fn[1] === undefined ? "function" : "method",
        name,
        exported: GO_EXPORTED(name),
        last: head.last,
        signature: head.text,
      };
    }
    if (row.startsWith("type ")) return type(row, "type");
    const value = /^(const|var)\s+(\w+(?:\s*,\s*\w+)*)/u.exec(row);
    return value
      ? names(value[2] as string)
          .filter((name) => name !== "_")
          .map((name) => ({ kind: value[1] as string, name, exported: GO_EXPORTED(name) }))
      : undefined;
  });
}

const RUST_MODS =
  "(?:pub(?:\\s*\\([^)]*\\))?\\s+)?(?:(?:default|async|const|unsafe|safe|extern)\\s+)*";
const pub = (row: string) => /^\s*pub\b/u.test(row);
function scanRust(lines: readonly string[], code: string[]): Symbol[] {
  const FN = new RegExp(`^\\s*${RUST_MODS}fn\\s+(\\w+)`, "u");
  const ITEM = new RegExp(
    `^\\s*${RUST_MODS}(struct|enum|union|trait|mod|type|const|static)\\s+(?:mut\\s+)?(\\w+)`,
    "u",
  );
  const IMPL = /^\s*(?:unsafe\s+)?impl\b/u;
  return scanBraces(lines, code, (at, place) => {
    const row = code[at] as string;
    const inside = place.container?.kind;
    if (inside === "enum") {
      const variant = /^\s*([A-Z]\w*)\s*(?:[,({=]|$)/u.exec(row);
      return variant ? { kind: "variant", name: variant[1] as string, exported: true } : undefined;
    }
    if (inside === "struct" || inside === "union") {
      const field = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?(\w+)\s*:/u.exec(row);
      return field ? { kind: "property", name: field[1] as string, exported: pub(row) } : undefined;
    }
    const head = header(lines, code, at, /\{|;/u, 6);
    const members = inside === "impl" || inside === "trait";
    const fn = FN.exec(row);
    if (fn)
      return {
        kind: members ? "method" : "function",
        name: fn[1] as string,
        exported: pub(row),
        last: head.last,
        signature: head.text,
      };
    if (IMPL.test(row))
      return {
        kind: "impl",
        name: head.masked.replace(/^(?:unsafe\s+)?impl\s*/u, "").replace(/\s+where\b.*$/u, ""),
        exported: false,
        container: true,
        last: head.last,
        signature: head.text,
      };
    const item = ITEM.exec(row);
    if (item) {
      const kind = item[1] as string;
      return {
        kind,
        name: item[2] as string,
        exported: pub(row),
        container: ["struct", "enum", "union", "trait", "mod"].includes(kind),
        last: head.last,
        signature: head.text,
      };
    }
    const macro = /^\s*macro_rules!\s*(\w+)/u.exec(row);
    return macro ? { kind: "macro", name: macro[1] as string, exported: true } : undefined;
  });
}

const JAVA_MODS =
  "(?:(?:public|protected|private|static|final|abstract|sealed|non-sealed|strictfp|default|synchronized|native|transient|volatile)\\s+)*";
const ANNOTATIONS = "(?:@\\w+(?:\\.\\w+)*(?:\\([^)]*\\))?\\s+)*";
function scanJava(lines: readonly string[], code: string[]): Symbol[] {
  const TYPE = new RegExp(
    `^\\s*${ANNOTATIONS}${JAVA_MODS}(class|interface|enum|record|@interface)\\s+(\\w+)`,
    "u",
  );
  const METHOD = new RegExp(
    `^\\s*${ANNOTATIONS}${JAVA_MODS}(?:<[^()]*?>\\s+)?(?:([\\w.<>\\[\\]?,&\\s]+?)\\s+)?(\\w+)\\s*\\(`,
    "u",
  );
  const FIELD = new RegExp(
    `^\\s*${ANNOTATIONS}${JAVA_MODS}[\\w.<>\\[\\]?,&\\s]+?\\s+(\\w+)\\s*(?:=|;|,)`,
    "u",
  );
  const KEYWORDS = new Set([
    "if",
    "for",
    "while",
    "switch",
    "return",
    "new",
    "throw",
    "synchronized",
  ]);
  return scanBraces(lines, code, (at, place) => {
    const row = code[at] as string;
    const inside = place.container;
    const type = TYPE.exec(row);
    if (type) {
      const head = header(lines, code, at, /\{|;/u, 6);
      return {
        kind: type[1] === "@interface" ? "annotation" : (type[1] as string),
        name: type[2] as string,
        exported: /\bpublic\b/u.test(head.masked) || inside?.kind === "interface",
        container: true,
        last: head.last,
        signature: head.text,
      };
    }
    if (!inside || /^\s*@\w+\s*(?:\([^)]*\))?\s*$/u.test(row)) return undefined;
    if (inside.kind === "enum") {
      const constant = /^\s*([A-Z_][A-Z0-9_]*)\b\s*(?:\(|,|;|\{|$)/u.exec(row);
      if (constant) return { kind: "constant", name: constant[1] as string, exported: true };
    }
    // A record's compact constructor has no parameter list.
    if (
      inside.kind === "record" &&
      new RegExp(`^\\s*(?:public\\s+)?${inside.name}\\s*\\{`, "u").test(row)
    )
      return { kind: "constructor", name: inside.name, exported: true };
    const head = header(lines, code, at, /\{|;/u, 8);
    const exported = /\bpublic\b/u.test(head.masked) || inside.kind === "interface";
    const method = METHOD.exec(head.masked);
    if (
      method &&
      !KEYWORDS.has(method[2] as string) &&
      !head.masked.slice(0, method.index + method[0].length).includes("=")
    ) {
      const name = method[2] as string;
      const constructor =
        method[1] === undefined && (name === inside.name || inside.kind === "record");
      if (method[1] !== undefined || constructor)
        return {
          kind: constructor ? "constructor" : "method",
          name,
          exported,
          last: head.last,
          signature: head.text,
        };
    }
    const field = FIELD.exec(row);
    return field
      ? {
          kind: "property",
          name: field[1] as string,
          exported: exported || inside.kind === "interface",
        }
      : undefined;
  });
}

const C_KEYWORDS = new Set(["if", "for", "while", "switch", "return", "sizeof", "defined", "else"]);
function scanC(lines: readonly string[], code: string[]): Symbol[] {
  const macros: Symbol[] = [];
  // Preprocessor lines (and their continuations) leave the code view so their braces never count.
  for (let at = 0; at < code.length; at++) {
    if (!/^\s*#/u.test(code[at] ?? "")) continue;
    const define = /^\s*#\s*define\s+(\w+)/u.exec(code[at] ?? "");
    let end = at;
    while (/\\\s*$/u.test(lines[end] ?? "") && end + 1 < code.length) end++;
    if (define)
      macros.push({
        kind: "macro",
        name: define[1] as string,
        line: at + 1,
        signature: clip(
          flat(lines[at] ?? "")
            .replace(/\\$/u, "")
            .trim(),
        ),
        depth: 0,
        exported: true,
      });
    for (let i = at; i <= end; i++) code[i] = "";
    at = end;
  }
  const QUALIFIERS =
    "(?:(?:static|inline|extern|const|volatile|unsigned|signed|struct|enum|union)\\s+)*";
  const FUNCTION = new RegExp(`^\\s*${QUALIFIERS}[A-Za-z_][\\w\\s*]*?[\\s*](\\w+)\\s*\\(`, "u");
  const VARIABLE = new RegExp(
    `^\\s*${QUALIFIERS}[A-Za-z_][\\w\\s*]*?[\\s*](\\w+)\\s*(?:\\[[^\\]]*\\]\\s*)*(?:=|;)`,
    "u",
  );
  const symbols = scanBraces(
    lines,
    code,
    (at, place) => {
      if (place.container) return undefined;
      const row = code[at] as string;
      const record = /^\s*(typedef\s+)?(struct|union|enum)\s*(\w*)\s*(?:\{|$)/u.exec(row);
      if (
        record &&
        (row.includes("{") || /^\s*(?:typedef\s+)?(?:struct|union|enum)\s+\w+\s*$/u.test(row))
      ) {
        const anonymous = record[3] === "";
        if (!row.includes("{")) return undefined;
        if (anonymous && record[1] === undefined) return undefined;
        return {
          kind: record[2] as string,
          name: record[3] as string,
          exported: true,
          container: true,
          closes: anonymous,
        };
      }
      const alias =
        /^\s*typedef\b[^;{]*?\(\s*\*\s*(\w+)\s*\)|^\s*typedef\b[^;{]*?\b(\w+)\s*(?:\[[^\]]*\]\s*)*;/u.exec(
          row,
        );
      if (alias) return { kind: "typedef", name: (alias[1] ?? alias[2]) as string, exported: true };
      if (/^\s*typedef\b/u.test(row)) return undefined;
      const head = header(lines, code, at, /\{|;/u, 8);
      const fn = FUNCTION.exec(head.masked);
      if (
        fn &&
        !C_KEYWORDS.has(fn[1] as string) &&
        !head.masked.slice(0, fn.index + fn[0].length).includes("=")
      ) {
        const defined = head.masked.endsWith("{") || (code[head.last] ?? "").includes("{");
        return {
          kind: defined ? "function" : "prototype",
          name: fn[1] as string,
          exported: !/\bstatic\b/u.test(head.masked),
          last: head.last,
          signature: head.text,
        };
      }
      const variable = VARIABLE.exec(row);
      return variable && !C_KEYWORDS.has(variable[1] as string)
        ? {
            kind: "variable",
            name: variable[1] as string,
            exported: !/\bstatic\b/u.test(row),
          }
        : undefined;
    },
    /^\s*\}\s*(?:\w+\s+)*?(\w+)\s*(?:\[[^\]]*\]\s*)*[,;]/u,
  );
  return [...symbols, ...macros].toSorted((a, b) => a.line - b.line);
}

/** The declarations of `text` in a scanned language (a key of {@link SCANNED}). */
export function scanSymbols(language: string, text: string): Symbol[] {
  const lex = LEXICAL[language];
  if (!lex) throw new Error(`No scanner for ${language}`);
  const lines = text.split("\n");
  const code = mask(text, lex).split("\n");
  switch (language) {
    case "python":
      return scanPython(lines, code);
    case "go":
      return scanGo(lines, code);
    case "rust":
      return scanRust(lines, code);
    case "java":
      return scanJava(lines, code);
    default:
      return scanC(lines, code);
  }
}

const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/**
 * One-based line of the first bracket that closes the wrong kind or never closes, comments and
 * strings skipped; undefined when they balance or the language has no scanner. Not a parser: it is
 * what is left to check an edit with when no grammar is cached.
 */
export function bracketBreak(language: string, text: string): number | undefined {
  const lex = LEXICAL[language];
  if (!lex) return undefined;
  const open: { char: string; line: number }[] = [];
  let line = 1;
  for (const char of mask(text, lex)) {
    if (char === "\n") line++;
    else if (char === "(" || char === "[" || char === "{") open.push({ char, line });
    else if (CLOSERS[char] !== undefined && open.pop()?.char !== CLOSERS[char]) return line;
  }
  return open.at(-1)?.line;
}
