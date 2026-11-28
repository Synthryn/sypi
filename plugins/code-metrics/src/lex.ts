import type { Kind } from "./languages.ts";

export interface Tok {
  readonly s: string;
  readonly k: "id" | "num" | "str" | "op";
  readonly line: number;
  /** The line the token ends on (a multi-line string ends later than it starts). */
  readonly end: number;
  readonly col: number;
  /** First token of a logical line (Python: not inside brackets or after a backslash). */
  readonly bol: boolean;
}

const OPS = [
  "===",
  "!==",
  "<<=",
  ">>=",
  ">>>",
  "**=",
  "&&=",
  "||=",
  "??=",
  "...",
  "=>",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "??",
  "?.",
  "?:",
  "->",
  "::",
  "++",
  "--",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "<<",
  ">>",
  "**",
  ":=",
];
const ID = /[A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*/uy;
const NUM = /\d[\w.]*/uy;
/** After these words a `/` starts a regular expression, not a division. */
const BEFORE_REGEX: Readonly<Record<string, true>> = {
  return: true,
  typeof: true,
  case: true,
  in: true,
  of: true,
  delete: true,
  void: true,
  throw: true,
  new: true,
  else: true,
  do: true,
  yield: true,
  await: true,
};

/**
 * Reads source into identifiers, numbers, strings (their text dropped) and operators, with comments
 * left out. This is a tokenizer, not a parser: it is right about what is code and what is a string or
 * comment for the four languages it knows, which is all the complexity estimate needs.
 */
export function lex(text: string, kind: Kind): Tok[] {
  const out: Tok[] = [];
  const n = text.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let fresh = true;
  let depth = 0;
  const slash = kind !== "py";
  const hash = kind === "py";

  const push = (s: string, k: Tok["k"], startLine: number, startCol: number) => {
    out.push({ s, k, line: startLine, end: line, col: startCol, bol: fresh });
    fresh = false;
  };
  const newline = (at: number) => {
    line += 1;
    lineStart = at + 1;
    if (depth === 0) fresh = true;
  };
  /** Moves past a string closed by `close`, honouring backslash escapes. */
  const skipQuoted = (from: number, close: string) => {
    // Only some strings span lines; an unclosed plain quote ends with its line.
    const spans = close.length > 1 || close === "`" || (kind === "rs" && close === '"');
    let at = from;
    while (at < n) {
      const char = text.charAt(at);
      if (char === "\\") {
        at += 1;
        if (text.charAt(at) === "\n") {
          line += 1;
          lineStart = at + 1;
        }
      } else if (char === "\n") {
        if (!spans) return at;
        line += 1;
        lineStart = at + 1;
      } else if (text.startsWith(close, at)) return at + close.length;
      at += 1;
    }
    return n;
  };
  const skipTemplate = (from: number): number => {
    let at = from;
    while (at < n) {
      const char = text.charAt(at);
      if (char === "\\") at += 1;
      else if (char === "\n") {
        line += 1;
        lineStart = at + 1;
      } else if (char === "`") return at + 1;
      else if (char === "$" && text.charAt(at + 1) === "{") {
        let braces = 1;
        at += 2;
        while (at < n && braces > 0) {
          const inner = text.charAt(at);
          if (inner === "{") braces += 1;
          else if (inner === "}") braces -= 1;
          else if (inner === "`") {
            at = skipTemplate(at + 1) - 1;
          } else if (inner === '"' || inner === "'") at = skipQuoted(at + 1, inner) - 1;
          else if (inner === "\n") {
            line += 1;
            lineStart = at + 1;
          }
          at += 1;
        }
        continue;
      }
      at += 1;
    }
    return n;
  };
  const skipRaw = (from: number): number => {
    // `r"..."`, `r#"..."#`: `from` is at the first `#` or the quote.
    let hashes = 0;
    let at = from;
    while (text.charAt(at) === "#") {
      hashes += 1;
      at += 1;
    }
    if (text.charAt(at) !== '"') return from;
    const close = `"${"#".repeat(hashes)}`;
    return skipQuoted(at + 1, close) || n;
  };

  while (i < n) {
    const char = text.charAt(i);
    if (char === "\n") {
      newline(i);
      i += 1;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r") {
      i += 1;
      continue;
    }
    const startLine = line;
    const col = i - lineStart;
    if (char === "/" && slash && text.charAt(i + 1) === "/") {
      while (i < n && text.charAt(i) !== "\n") i += 1;
      continue;
    }
    if (hash && char === "#") {
      while (i < n && text.charAt(i) !== "\n") i += 1;
      continue;
    }
    if (hash && char === "\\" && text.charAt(i + 1) === "\n") {
      i += 2;
      line += 1;
      lineStart = i;
      continue;
    }
    if (char === "/" && slash && text.charAt(i + 1) === "*") {
      let levels = 1;
      i += 2;
      while (i < n && levels > 0) {
        if (text.startsWith("*/", i)) {
          levels -= 1;
          i += 2;
        } else if (kind === "rs" && text.startsWith("/*", i)) {
          levels += 1;
          i += 2;
        } else {
          if (text.charAt(i) === "\n") {
            line += 1;
            lineStart = i + 1;
          }
          i += 1;
        }
      }
      continue;
    }
    if (char === '"' || char === "'" || (char === "`" && kind !== "py" && kind !== "rs")) {
      if (kind === "rs" && char === "'") {
        // A char literal, or a lifetime such as 'a.
        const literal =
          text.charAt(i + 1) === "\\"
            ? text.indexOf("'", i + 3)
            : text.charAt(i + 2) === "'"
              ? i + 2
              : -1;
        if (literal < 0) {
          ID.lastIndex = i + 1;
          const lifetime = ID.exec(text);
          i = lifetime ? ID.lastIndex : i + 1;
          push("'", "op", startLine, col);
          continue;
        }
        i = literal + 1;
      } else if (char === "`") i = kind === "go" ? skipQuoted(i + 1, "`") : skipTemplate(i + 1);
      else if (hash && text.startsWith(char.repeat(3), i)) i = skipQuoted(i + 3, char.repeat(3));
      else i = skipQuoted(i + 1, char);
      push("", "str", startLine, col);
      continue;
    }
    if (kind === "js" && char === "/") {
      const last = out.at(-1);
      const regex =
        last === undefined ||
        (last.k === "op" && ![")", "]", "}"].includes(last.s)) ||
        (last.k === "id" && BEFORE_REGEX[last.s] === true);
      if (regex) {
        let at = i + 1;
        let inClass = false;
        while (at < n && text.charAt(at) !== "\n") {
          const c = text.charAt(at);
          if (c === "\\") at += 1;
          else if (c === "[") inClass = true;
          else if (c === "]") inClass = false;
          else if (c === "/" && !inClass) break;
          at += 1;
        }
        if (text.charAt(at) === "/") {
          ID.lastIndex = at + 1;
          ID.exec(text);
          i = ID.lastIndex > at + 1 ? ID.lastIndex : at + 1;
          push("", "str", startLine, col);
          continue;
        }
      }
    }
    ID.lastIndex = i;
    const word = ID.exec(text);
    if (word) {
      const s = word[0];
      i = ID.lastIndex;
      if (kind === "rs" && (s === "r" || s === "br") && /["#]/u.test(text.charAt(i))) {
        const after = skipRaw(i);
        if (after !== i) {
          i = after;
          push("", "str", startLine, col);
          continue;
        }
      }
      push(s, "id", startLine, col);
      continue;
    }
    if (char >= "0" && char <= "9") {
      NUM.lastIndex = i;
      NUM.exec(text);
      i = NUM.lastIndex;
      push("0", "num", startLine, col);
      continue;
    }
    const op = OPS.find((candidate) => text.startsWith(candidate, i));
    const s = op ?? char;
    if (s === "(" || s === "[" || s === "{") depth += 1;
    else if ((s === ")" || s === "]" || s === "}") && depth > 0) depth -= 1;
    i += s.length;
    push(s, "op", startLine, col);
  }
  return out;
}
