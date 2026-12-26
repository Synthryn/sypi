/** Text split into lines for line-addressed edits, remembering what it takes to join it back. */
interface LineText {
  readonly lines: string[];
  readonly crlf: boolean;
  readonly finalNewline: boolean;
}

export type EditOutcome =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string };

export const refuse = (reason: string): EditOutcome => ({ ok: false, reason });

export function splitLines(text: string): LineText {
  const crlf = text.includes("\r\n");
  const normal = crlf ? text.replaceAll("\r\n", "\n") : text;
  const lines = normal.split("\n");
  const finalNewline = lines.length > 1 && lines[lines.length - 1] === "";
  if (finalNewline) lines.pop();
  // An empty file has no lines at all, not one empty line.
  if (normal === "") lines.length = 0;
  return { lines, crlf, finalNewline };
}

export function joinLines(source: LineText, lines: readonly string[]): string {
  const body = lines.join("\n") + (source.finalNewline && lines.length > 0 ? "\n" : "");
  return source.crlf ? body.replaceAll("\n", "\r\n") : body;
}

/** Payload text with the line endings the model happened to use made uniform. */
export const payloadLines = (payload: string): string[] =>
  payload.replaceAll("\r\n", "\n").split("\n");

/** What a run lets an edit do beyond exact matching. */
export interface EditOptions {
  /** Accept a unique match whose lines equal the asked-for ones ignoring whitespace in at least this share (0 to 1) of them. */
  readonly fuzzy?: { readonly threshold: number };
}

export const squash = (line: string): string => line.replace(/\s+/gu, " ").trim();

/** Start lines of every window of `block.length` lines that matches `block` ignoring whitespace in at least `threshold` of its lines. */
export function similarWindows(
  lines: readonly string[],
  block: readonly string[],
  threshold: number,
): number[] {
  if (block.length === 0) return [];
  const have = lines.map(squash);
  const want = block.map(squash);
  const found: number[] = [];
  for (let at = 0; at + want.length <= have.length; at++) {
    let same = 0;
    for (const [i, line] of want.entries()) if (have[at + i] === line) same++;
    if (same / want.length >= threshold) found.push(at);
  }
  return found;
}

const QUOTED = 60;

/** A line for an error message, cut between words: half a secret would no longer be recognised and masked. */
export function quoteLine(line: string): string {
  if (line.length <= QUOTED) return line;
  return `${line
    .slice(0, QUOTED + 1)
    .replace(/\S+$/u, "")
    .trimEnd()}…`;
}
