import { StringDecoder } from "node:string_decoder";
import { safe, type RedactOutput } from "./job-output.ts";

/** Longest pattern a watch accepts, and the longest stretch of a line it is tried on. */
const MAX_WATCH_PATTERN = 120;
const MAX_WATCH_LINE = 400;
const QUANTIFIERS = "+*{";

/**
 * Compiles a model's pattern for matching output lines. The pattern runs inside the runtime, so it
 * must not be able to stall it: no look-arounds or back-references, and no quantified group that
 * holds a quantifier or an alternative (the shapes that backtrack without bound).
 */
export function compileWatch(source: string): RegExp {
  if (source === "" || source.length > MAX_WATCH_PATTERN)
    throw new Error(`a watch pattern is 1 to ${MAX_WATCH_PATTERN} characters`);
  if (/\\[1-9k]|\(\?[<=!]/u.test(source))
    throw new Error("a watch pattern takes no look-around or back-reference");
  let inClass = false;
  let unbounded = 0;
  let quantifiers = 0;
  // Whether each open group holds a quantifier or an alternative so far.
  const risky: boolean[] = [];
  let afterQuantifier = false;
  for (let at = 0; at < source.length; at++) {
    const c = source[at] as string;
    const lazyMark = c === "?" && afterQuantifier;
    const groupOpt = c === "?" && source[at - 1] === "(";
    afterQuantifier = false;
    if (c === "\\") at += 1;
    else if (inClass) inClass = c !== "]";
    else if (c === "[") inClass = true;
    else if (c === "(") risky.push(false);
    else if (c === ")") {
      const held = risky.pop() === true;
      if (held && QUANTIFIERS.includes(source[at + 1] ?? ""))
        throw new Error("a watch pattern may not repeat a group that holds a repeat or an |");
      if (held && risky.length > 0) risky[risky.length - 1] = true;
    } else if (c === "|") {
      if (risky.length > 0) risky[risky.length - 1] = true;
    } else if (!lazyMark && !groupOpt && (c === "?" || QUANTIFIERS.includes(c))) {
      quantifiers += 1;
      if (c === "+" || c === "*" || /^\{\d+,\}/u.test(source.slice(at))) unbounded += 1;
      if (c === "{") at = Math.max(at, source.indexOf("}", at));
      if (c !== "?" && risky.length > 0) risky[risky.length - 1] = true;
      afterQuantifier = true;
    }
  }
  if (unbounded > 1 || quantifiers > 4)
    throw new Error(
      "a watch pattern takes at most one open-ended repeat (+, *, {n,}) and four repeats in all",
    );
  try {
    return new RegExp(source, "u");
  } catch (error) {
    throw new Error(`not a valid pattern: ${error instanceof Error ? error.message : "?"}`, {
      cause: error,
    });
  }
}

/**
 * Picks the lines of a running job's output that match a pattern and hands them over in batches: at
 * most one batch per `intervalMs` and `maxLines` lines in all, so a chatty job cannot flood the agent.
 */
export class LineWatch {
  readonly #decoder = new StringDecoder("utf8");
  readonly #pending: string[] = [];
  #partial = "";
  #inKey = false;
  #sent = 0;
  #timer: NodeJS.Timeout | undefined;

  readonly #pattern: RegExp;
  readonly #maxLines: number;
  readonly #intervalMs: number;
  readonly #deliver: (lines: readonly string[], last: boolean) => void;
  readonly #redact: RedactOutput | undefined;

  /** `deliver`'s `last`: the line budget is spent, so nothing more will follow. */
  constructor(
    pattern: RegExp,
    maxLines: number,
    intervalMs: number,
    deliver: (lines: readonly string[], last: boolean) => void,
    redact?: RedactOutput,
  ) {
    this.#pattern = pattern;
    this.#maxLines = maxLines;
    this.#intervalMs = intervalMs;
    this.#deliver = deliver;
    this.#redact = redact;
  }

  feed(chunk: Buffer): void {
    const lines = (this.#partial + this.#decoder.write(chunk)).split("\n");
    this.#partial = lines.pop() ?? "";
    this.#take(lines);
  }

  /** The job ended: the unfinished line counts, and what is pending goes out now. */
  end(): void {
    this.#take([this.#partial + this.#decoder.end()]);
    this.#partial = "";
    this.#flush();
  }

  #take(lines: readonly string[]): void {
    for (const line of lines) {
      if (this.#sent + this.#pending.length >= this.#maxLines) break;
      // A private key's inner lines carry no marker a pattern could know them by.
      const inside = this.#inKey;
      if (/-----(?:BEGIN|END) [A-Z ]*PRIVATE KEY/u.test(line)) this.#inKey = line.includes("BEGIN");
      if (inside) continue;
      const plain = safe(line.replace(/\r$/u, ""), this.#redact).slice(0, MAX_WATCH_LINE);
      if (plain !== "" && this.#pattern.test(plain)) this.#pending.push(plain);
    }
    if (this.#pending.length > 0 && this.#timer === undefined) {
      this.#timer = setTimeout(() => this.#flush(), this.#intervalMs);
      this.#timer.unref();
    }
  }

  #flush(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#pending.length === 0) return;
    const lines = this.#pending.splice(0);
    this.#sent += lines.length;
    this.#deliver(lines, this.#sent >= this.#maxLines);
  }
}
