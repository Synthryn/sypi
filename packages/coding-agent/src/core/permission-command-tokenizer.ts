/**
 * Bash tokenizer for the command guard: a command line → raw segments.
 *
 * Splits `&&`/`||`/`;`/`|`/`&` chains, removes quoting tricks (including ANSI-C
 * `$'\x72\x6d'`), and records the bodies of `$(…)`/backtick command
 * substitutions and `<(…)`/`>(…)` process substitutions so the guard can
 * analyze each as a command in its own right. This is lexical analysis. It
 * finds command boundaries and does not interpret commands.
 * permission-command-guard.ts owns that.
 */

/** How a simple command chains onto the previous one ("sub" = substitution). */
export type Connector = "start" | "&&" | "||" | ";" | "|" | "&" | "sub";

export interface Token {
  text: string;
  /** Token contains an expansion or glob that can change the command name. */
  sub: boolean;
}

export interface RawSegment {
  tokens: Token[];
  connector: Connector;
  /** Raw inner strings of `$(…)`/backtick substitutions in this segment. */
  substitutions: string[];
}

/** Read a `$(…)` body starting after the opening paren; returns [inner, end]. */
function readSubstitution(input: string, start: number): [string, number, boolean] {
  let depth = 1;
  let i = start;
  while (i < input.length && depth > 0) {
    const c = input[i];
    if (c === "(") depth += 1;
    else if (c === ")") depth -= 1;
    if (depth > 0) i += 1;
  }
  return [input.slice(start, i), Math.min(i + 1, input.length), depth === 0];
}

/** Read a backtick body starting after the opening backtick. */
function readBacktick(input: string, start: number): [string, number, boolean] {
  let i = start;
  while (i < input.length) {
    if (input[i] === "\\" && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (input[i] === "`") return [input.slice(start, i), i + 1, true];
    i += 1;
  }
  return [input.slice(start, i), i, false];
}

export type OpaqueShellReason =
  | "command-substitution"
  | "heredoc"
  | "redirect"
  | "unterminated-escape"
  | "unterminated-quote";

/**
 * Find shell syntax whose execution cannot be represented by the normalizer.
 * This pass intentionally reports the whole input as opaque: a nested or
 * redirected value can affect a command that lexical token inspection cannot
 * prove safe.
 */
export function scanOpaqueSyntax(input: string): readonly OpaqueShellReason[] {
  const reasons: OpaqueShellReason[] = [];
  const mark = (reason: OpaqueShellReason): void => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  let quote: "single" | "double" | undefined;
  let index = 0;
  while (index < input.length) {
    const character = input[index] ?? "";
    if (quote === "single") {
      if (character === "'") quote = undefined;
      index += 1;
      continue;
    }
    if (quote === "double") {
      if (character === "\\") {
        if (index + 1 >= input.length) mark("unterminated-escape");
        index += 2;
        continue;
      }
      if (character === '"') {
        quote = undefined;
        index += 1;
        continue;
      }
      if (character === "$" && input[index + 1] === "(") {
        const [, end, closed] = readSubstitution(input, index + 2);
        mark("command-substitution");
        if (!closed) mark("unterminated-quote");
        index = end;
        continue;
      }
      if (character === "`") {
        const [, end, closed] = readBacktick(input, index + 1);
        mark("command-substitution");
        if (!closed) mark("unterminated-quote");
        index = end;
        continue;
      }
      index += 1;
      continue;
    }
    if (character === "\\") {
      if (index + 1 >= input.length) mark("unterminated-escape");
      index += 2;
      continue;
    }
    if (character === "'") {
      quote = "single";
      index += 1;
      continue;
    }
    if (character === '"') {
      quote = "double";
      index += 1;
      continue;
    }
    if (
      character === "#" &&
      (index === 0 || /\s/.test(input[index - 1] ?? "") || ";|&".includes(input[index - 1] ?? ""))
    ) {
      const newline = input.indexOf("\n", index);
      index = newline === -1 ? input.length : newline + 1;
      continue;
    }
    if (character === "$" && input[index + 1] === "(") {
      const [, end, closed] = readSubstitution(input, index + 2);
      mark("command-substitution");
      if (!closed) mark("unterminated-quote");
      index = end;
      continue;
    }
    if (character === "`") {
      const [, end, closed] = readBacktick(input, index + 1);
      mark("command-substitution");
      if (!closed) mark("unterminated-quote");
      index = end;
      continue;
    }
    if (character === "<" || character === ">") {
      if (input[index + 1] === "(") {
        const [, end, closed] = readSubstitution(input, index + 2);
        mark("command-substitution");
        if (!closed) mark("unterminated-quote");
        index = end;
        continue;
      }
      if (character === "<" && input[index + 1] === "<") {
        mark("heredoc");
        while (input[index + 1] === "<") index += 1;
      } else mark("redirect");
    }
    index += 1;
  }
  if (quote !== undefined) mark("unterminated-quote");
  return reasons;
}

/** Single-character ANSI-C escapes; the numeric forms are decoded separately. */
const ANSI_C_ESCAPES: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?",
};

/**
 * Read an ANSI-C `$'…'` body starting after the opening quote, decoding the
 * escapes bash decodes. Without this, `$'\x72\x6d' -rf /` tokenizes to the
 * literal `$\x72\x6d` while bash runs `rm`, and every pattern below misses.
 */
function readAnsiCQuote(input: string, start: number): [string, number] {
  let out = "";
  let i = start;
  while (i < input.length && input[i] !== "'") {
    if (input[i] !== "\\" || i + 1 >= input.length) {
      out += input[i] ?? "";
      i += 1;
      continue;
    }
    const code = input[i + 1] ?? "";
    const simple = ANSI_C_ESCAPES[code];
    if (simple !== undefined) {
      out += simple;
      i += 2;
      continue;
    }
    // Numeric forms: \nnn octal, \xHH hex, \uHHHH and \UHHHHHHHH code points.
    const numeric =
      /^(?:([0-7]{1,3})|x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8}))/.exec(
        input.slice(i + 1),
      );
    const [octal, hex, short, long] = [numeric?.[1], numeric?.[2], numeric?.[3], numeric?.[4]];
    const value =
      octal !== undefined
        ? Number.parseInt(octal, 8)
        : (hex ?? short ?? long) !== undefined
          ? Number.parseInt(hex ?? short ?? long ?? "", 16)
          : undefined;
    if (numeric === null || numeric === undefined || value === undefined) {
      out += code; // unknown escape: bash keeps the character itself
      i += 2;
      continue;
    }
    out += String.fromCodePoint(value);
    i += 1 + (numeric[0]?.length ?? 0);
  }
  return [out, Math.min(i + 1, input.length)];
}

/** Does a `$` at `i` begin a bare `$NAME` / `${NAME}` parameter expansion? */
function startsParameter(input: string, i: number): boolean {
  return /^[A-Za-z_{]/.test(input[i + 1] ?? "");
}

export function splitSegments(input: string): RawSegment[] {
  const segments: RawSegment[] = [];
  let tokens: Token[] = [];
  let substitutions: string[] = [];
  let connector: Connector = "start";
  let cur = "";
  let curSub = false;
  let started = false;

  const pushToken = (): void => {
    if (started) tokens.push({ text: cur, sub: curSub });
    cur = "";
    curSub = false;
    started = false;
  };
  const pushSegment = (next: Connector): void => {
    pushToken();
    segments.push({ tokens, connector, substitutions });
    tokens = [];
    substitutions = [];
    connector = next;
  };
  const takeSubstitution = (i: number): number => {
    // Record the inner command for `$(…)`, `<(…)`, or `>(…)` and keep the
    // literal text in the token.
    if (tokens.length === 0) curSub = true;
    started = true;
    const [inner, end] = readSubstitution(input, i + 2);
    substitutions.push(inner);
    cur += input.slice(i, end);
    return end;
  };
  const takeBacktick = (i: number): number => {
    if (tokens.length === 0) curSub = true;
    started = true;
    const [inner, end] = readBacktick(input, i + 1);
    substitutions.push(inner);
    cur += input.slice(i, end);
    return end;
  };

  /** A command-head token containing an expansion or glob resolves at runtime. */
  const markDynamicHead = (): void => {
    if (tokens.length === 0) curSub = true;
  };

  let i = 0;
  const n = input.length;
  while (i < n) {
    const ch = input[i] ?? "";
    if (ch === "$" && input[i + 1] === "'") {
      const [decoded, end] = readAnsiCQuote(input, i + 2);
      cur += decoded;
      started = true;
      i = end;
      continue;
    }
    if (ch === "'") {
      started = true;
      i += 1;
      while (i < n && input[i] !== "'") {
        cur += input[i] ?? "";
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      started = true;
      i += 1;
      while (i < n && input[i] !== '"') {
        const c = input[i] ?? "";
        if (c === "\\" && i + 1 < n) {
          const next = input[i + 1] ?? "";
          if (next === '"' || next === "\\" || next === "$" || next === "`") {
            cur += next;
            i += 2;
            continue;
          }
          cur += c;
          i += 1;
          continue;
        }
        if (c === "$" && input[i + 1] === "(") {
          i = takeSubstitution(i);
          continue;
        }
        if (c === "`") {
          i = takeBacktick(i);
          continue;
        }
        if (c === "$" && startsParameter(input, i)) markDynamicHead();
        cur += c;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "\\" && i + 1 < n) {
      cur += input[i + 1] ?? "";
      started = true;
      i += 2;
      continue;
    }
    if (ch === "$" && input[i + 1] === "(") {
      i = takeSubstitution(i);
      continue;
    }
    // Process substitution `<(…)` or `>(…)` runs its body, so treat it like
    // a command substitution (otherwise dropRedirects would eat `<` + command).
    if ((ch === "<" || ch === ">") && input[i + 1] === "(") {
      i = takeSubstitution(i);
      continue;
    }
    if (ch === "`") {
      i = takeBacktick(i);
      continue;
    }
    if (
      (ch === "*" || ch === "?" || (ch === "[" && cur !== "") || (ch === "{" && cur !== "")) &&
      tokens.length === 0
    )
      markDynamicHead();
    if (ch === "$" && startsParameter(input, i)) markDynamicHead();
    if (ch === " " || ch === "\t") {
      pushToken();
      i += 1;
      continue;
    }
    if (ch === "\n") {
      pushSegment(";");
      i += 1;
      continue;
    }
    if (ch === "&") {
      if (input[i + 1] === "&") {
        pushSegment("&&");
        i += 2;
        continue;
      }
      if (input[i + 1] === ">") {
        // Keep `&>` and `&>>` in the token for the redirect filter.
        cur += "&";
        started = true;
        i += 1;
        continue;
      }
      if (cur.endsWith(">") || cur.endsWith("<")) {
        // `2>&1` and `>&2` are redirect tokens, not control operators.
        cur += "&";
        i += 1;
        continue;
      }
      pushSegment("&");
      i += 1;
      continue;
    }
    if (ch === "|") {
      if (input[i + 1] === "|") {
        pushSegment("||");
        i += 2;
        continue;
      }
      pushSegment("|");
      i += input[i + 1] === "&" ? 2 : 1; // `|&` pipes stderr too
      continue;
    }
    if (ch === ";") {
      pushSegment(";");
      i += 1;
      continue;
    }
    if (ch === "(") {
      // A subshell open is meaningful at a command boundary. Drop the paren.
      pushToken();
      i += 1;
      continue;
    }
    if (ch === ")") {
      pushToken();
      i += 1;
      continue;
    }
    cur += ch;
    started = true;
    i += 1;
  }
  pushSegment("start"); // flush the final segment (its stored connector applies)
  return segments;
}
