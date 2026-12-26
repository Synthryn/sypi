import { createHash } from "node:crypto";
import {
  type EditOutcome,
  joinLines,
  payloadLines,
  quoteLine,
  refuse,
  splitLines,
} from "./lines.ts";

const HASH_LENGTH = 3;

/** Short content hash of one line; trailing blanks do not count so reformatting alone is not a change. */
export function lineHash(line: string): string {
  return createHash("sha256").update(line.trimEnd()).digest("hex").slice(0, HASH_LENGTH);
}

/** The file as the model sees it under this format: every line carries its number and hash. */
export function hashlineView(text: string): string {
  const { lines, crlf, finalNewline } = splitLines(text);
  const width = String(lines.length).length;
  const shown = lines.map(
    (line, index) => `${String(index + 1).padStart(width, " ")}#${lineHash(line)}|${line}`,
  );
  return joinLines({ lines, crlf, finalNewline }, shown);
}

type Verb = "replace" | "delete" | "after" | "before" | "append" | "prepend";
interface Operation {
  readonly verb: Verb;
  readonly first: number;
  readonly last: number;
  readonly body: string[];
  readonly header: string;
}

const ANCHOR = /^(\d+)#([0-9a-f]{3})$/u;
const HEADER = /^(replace|delete|after|before|append|prepend)(?:\s+(\S+?)(?:\.\.(\S+))?)?\s*$/u;

interface Anchor {
  readonly line: number;
  readonly hash: string;
}

function anchor(text: string): Anchor | undefined {
  const match = ANCHOR.exec(text);
  return match ? { line: Number(match[1]), hash: match[2] as string } : undefined;
}

/** Operations in the order written; a bad header, anchor, or body is refused with the line that caused it. */
function parse(payload: string): { ops: Operation[]; anchors: Anchor[] } | string {
  const ops: Operation[] = [];
  const anchors: Anchor[] = [];
  let current:
    | { verb: Verb; first: number; last: number; body: string[]; header: string }
    | undefined;
  const close = () => {
    if (current) ops.push(current);
    current = undefined;
  };
  for (const raw of payloadLines(payload)) {
    if (current && raw.startsWith("+")) {
      current.body.push(raw.slice(1));
      continue;
    }
    if (raw.trim() === "") continue;
    close();
    const header = HEADER.exec(raw.trim());
    if (!header) return `unrecognised edit line: ${quoteLine(raw)}`;
    const verb = header[1] as Verb;
    const whole = verb === "append" || verb === "prepend";
    if (whole !== (header[2] === undefined)) {
      return whole ? `${verb} takes no line anchor` : `${verb} needs a line anchor like 12#abc`;
    }
    let first = 0;
    let last = 0;
    if (header[2] !== undefined) {
      const start = anchor(header[2]);
      const end = header[3] === undefined ? start : anchor(header[3]);
      if (!start || !end) return `bad line anchor in: ${raw.trim()}`;
      if (header[3] !== undefined && verb !== "replace" && verb !== "delete") {
        return `${verb} takes one line anchor, not a range`;
      }
      if (end.line < start.line) return `range ends before it starts: ${raw.trim()}`;
      anchors.push(start, end);
      first = start.line;
      last = end.line;
    }
    current = { verb, first, last, body: [], header: raw.trim() };
  }
  close();
  if (ops.length === 0) return "no edits given";
  for (const op of ops) {
    const needsBody = op.verb !== "delete";
    if (needsBody && op.body.length === 0) return `${op.header} has no + lines`;
    if (!needsBody && op.body.length > 0) return `${op.header} must not carry + lines`;
  }
  return { ops, anchors };
}

/** The slice of the lines an operation replaces: `[from, to)` zero-based, and what takes its place. */
function span(op: Operation, count: number): { from: number; to: number } {
  switch (op.verb) {
    case "replace":
    case "delete":
      return { from: op.first - 1, to: op.last };
    case "after":
      return { from: op.first, to: op.first };
    case "before":
      return { from: op.first - 1, to: op.first - 1 };
    case "prepend":
      return { from: 0, to: 0 };
    default:
      return { from: count, to: count };
  }
}

/** Applies anchored edits; refuses, naming the line, when any anchor no longer matches the file. */
export function applyHashline(text: string, payload: string): EditOutcome {
  const source = splitLines(text);
  const parsed = parse(payload);
  if (typeof parsed === "string") return refuse(parsed);
  for (const { line, hash } of parsed.anchors) {
    const actual = source.lines[line - 1];
    if (actual === undefined)
      return refuse(`line ${line} does not exist; the file has ${source.lines.length} lines`);
    const now = lineHash(actual);
    if (now !== hash) {
      return refuse(`line ${line} changed (anchor ${hash}, now ${now}); read the file again`);
    }
  }
  const placed = parsed.ops.map((op) => ({ op, ...span(op, source.lines.length) }));
  const ordered = placed.toSorted((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 1; i < ordered.length; i++) {
    const before = ordered[i - 1];
    const here = ordered[i];
    if (before && here && here.from < before.to) {
      return refuse(`edits overlap: ${before.op.header} and ${here.op.header}`);
    }
  }
  const lines = [...source.lines];
  for (const { op, from, to } of ordered.toReversed()) lines.splice(from, to - from, ...op.body);
  return {
    ok: true,
    text: joinLines(
      { ...source, finalNewline: source.finalNewline || source.lines.length === 0 },
      lines,
    ),
  };
}
