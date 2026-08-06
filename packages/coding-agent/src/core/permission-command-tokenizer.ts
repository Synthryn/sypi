/**
 * Bash tokenizer for the command guard: a command line → raw segments.
 *
 * Splits `&&`/`||`/`;`/`|`/`&` chains, removes quoting tricks (including ANSI-C
 * `$'\x72\x6d'`), and records the bodies of `$(…)`/backtick command
 * substitutions and `<(…)`/`>(…)` process substitutions so the guard can
 * analyze each as a command in its own right. Lexical only: it decides where
 * one command ends and the next begins, never what any of them mean —
 * permission-command-guard.ts owns that.
 */

/** How a simple command chains onto the previous one ("sub" = substitution). */
export type Connector = "start" | "&&" | "||" | ";" | "|" | "&" | "sub";

export interface Token {
  text: string;
  /** Token begins with a command substitution — its value is dynamic. */
  sub: boolean;
}

export interface RawSegment {
  tokens: Token[];
  connector: Connector;
  /** Raw inner strings of `$(…)`/backtick substitutions in this segment. */
  substitutions: string[];
}

/** Read a `$(…)` body starting after the opening paren; returns [inner, end]. */
function readSubstitution(input: string, start: number): [string, number] {
  let depth = 1;
  let i = start;
  while (i < input.length && depth > 0) {
    const c = input[i];
    if (c === "(") depth += 1;
    else if (c === ")") depth -= 1;
    if (depth > 0) i += 1;
  }
  return [input.slice(start, i), Math.min(i + 1, input.length)];
}

/** Read a backtick body starting after the opening backtick. */
function readBacktick(input: string, start: number): [string, number] {
  let i = start;
  while (i < input.length && input[i] !== "`") i += 1;
  return [input.slice(start, i), Math.min(i + 1, input.length)];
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
    // `$(…)` / `<(…)` / `>(…)` — record the inner command and keep the
    // literal text in the token.
    if (cur === "") curSub = true;
    started = true;
    const [inner, end] = readSubstitution(input, i + 2);
    substitutions.push(inner);
    cur += input.slice(i, end);
    return end;
  };
  const takeBacktick = (i: number): number => {
    if (cur === "") curSub = true;
    started = true;
    const [inner, end] = readBacktick(input, i + 1);
    substitutions.push(inner);
    cur += input.slice(i, end);
    return end;
  };

  /** A token whose FIRST character begins an expansion resolves at runtime. */
  const markDynamicHead = (): void => {
    if (cur === "") curSub = true;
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
    // Process substitution `<(…)` / `>(…)` — the body runs, so treat it like
    // a command substitution (otherwise dropRedirects would eat `<` + command).
    if ((ch === "<" || ch === ">") && input[i + 1] === "(") {
      i = takeSubstitution(i);
      continue;
    }
    if (ch === "`") {
      i = takeBacktick(i);
      continue;
    }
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
        // `&>`/`&>>` redirect — keep in the token for the redirect filter.
        cur += "&";
        started = true;
        i += 1;
        continue;
      }
      if (cur.endsWith(">") || cur.endsWith("<")) {
        // `2>&1`, `>&2` — part of a redirect token, not a control operator.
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
      // Subshell open — only meaningful at a command boundary; drop the paren.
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
