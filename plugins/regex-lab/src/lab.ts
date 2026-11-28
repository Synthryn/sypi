import { syntaxError } from "./config.ts";
import { execute, type RawMatch } from "./engine.ts";
import { parse, type Parsed } from "./explain.ts";
import { risks, type Risk } from "./risk.ts";

export interface Found {
  readonly index: number;
  readonly length: number;
  readonly text: string;
  readonly groups: readonly { name: string; text: string; matched: boolean }[];
}

export interface Analysis {
  /** Why nothing ran (a syntax error or a refused flag); empty when it ran. */
  readonly error: string;
  readonly timedOut: boolean;
  /** The flags the run used (`g` may have been added). */
  readonly flags: string;
  readonly addedGlobal: boolean;
  readonly elapsedMs: number;
  readonly matches: readonly Found[];
  readonly truncated: boolean;
  readonly replaced: string | undefined;
  readonly parsed: Parsed;
  readonly risk: readonly Risk[];
}

export interface Request {
  readonly pattern: string;
  readonly flags: string;
  readonly text: string;
  readonly replacement?: string | undefined;
  readonly maxMatches: number;
  readonly timeoutMs: number;
  /** Adds `g` when it is missing so every match is listed. */
  readonly forceGlobal: boolean;
}

const EMPTY: Parsed = { tokens: [], captures: [] };

function found(raw: RawMatch, parsed: Parsed): Found {
  return {
    index: raw.index,
    length: raw.text.length,
    text: raw.text,
    groups: raw.groups.map((text, at) => ({
      name: parsed.captures[at] ?? String(at + 1),
      text: text ?? "",
      matched: text !== null,
    })),
  };
}

/** Checks the pattern, explains it, rates its risk and runs it over the text with the time guard. */
export async function analyze(request: Request): Promise<Analysis> {
  const addedGlobal = request.forceGlobal && !request.flags.includes("g");
  const flags = addedGlobal ? `${request.flags}g` : request.flags;
  const base = {
    flags,
    addedGlobal,
    timedOut: false,
    elapsedMs: 0,
    matches: [],
    truncated: false,
    replaced: undefined,
  };
  const problem = syntaxError(request.pattern, flags);
  if (problem !== undefined) return { ...base, error: problem, parsed: EMPTY, risk: [] };
  const parsed = parse(request.pattern, flags);
  const risk = risks(parsed.tokens);
  const outcome = await execute({
    pattern: request.pattern,
    flags,
    text: request.text,
    replacement: request.replacement,
    maxMatches: request.maxMatches,
    timeoutMs: request.timeoutMs,
  });
  if (outcome.status === "failed") return { ...base, error: outcome.message, parsed, risk };
  if (outcome.status === "timeout")
    return {
      ...base,
      timedOut: true,
      elapsedMs: outcome.elapsedMs,
      error: `Stopped after ${outcome.elapsedMs} ms: the pattern most likely backtracks without end on this text.`,
      parsed,
      risk,
    };
  return {
    ...base,
    error: "",
    elapsedMs: outcome.elapsedMs,
    matches: outcome.matches.map((raw) => found(raw, parsed)),
    truncated: outcome.truncated,
    replaced: outcome.replaced,
    parsed,
    risk,
  };
}

/** The text with every match between `open` and `close`, cut after `limit` characters of the text. */
export function highlight(
  text: string,
  matches: readonly Found[],
  open: string,
  close: string,
  limit: number,
): string {
  let out = "";
  let at = 0;
  for (const match of matches) {
    if (match.index >= limit) break;
    if (match.index < at) continue;
    const end = Math.min(match.index + match.length, limit);
    out += `${text.slice(at, match.index)}${open}${text.slice(match.index, end)}${close}`;
    at = end;
  }
  out += text.slice(at, limit);
  return text.length > limit ? `${out}…` : out;
}

/** A new line, tab and backslash as `\n`, `\t` and `\\`, so a one-line field can hold a text. */
export const toField = (text: string): string =>
  text.replace(/[\\\n\t]/gu, (c) => (c === "\n" ? "\\n" : c === "\t" ? "\\t" : "\\\\"));
export const fromField = (field: string): string =>
  field.replace(/\\([nt\\])/gu, (_, c: string) => (c === "n" ? "\n" : c === "t" ? "\t" : "\\"));

/** A text on one line: new lines, tabs and returns written out, long text cut. */
export function oneLine(text: string, limit: number): string {
  const shown = text.replace(/[\n\t\r]/gu, (c) =>
    c === "\n" ? "\\n" : c === "\t" ? "\\t" : "\\r",
  );
  return shown.length > limit ? `${shown.slice(0, limit - 1)}…` : shown;
}

export const plural = (n: number, word: string) =>
  `${n} ${word}${n === 1 ? "" : word.endsWith("ch") ? "es" : "s"}`;
