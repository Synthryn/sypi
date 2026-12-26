import {
  type EditOptions,
  type EditOutcome,
  joinLines,
  payloadLines,
  quoteLine,
  refuse,
  similarWindows,
  splitLines,
  squash,
} from "./lines.ts";

export interface Hunk {
  /** The old-side line the hunk's header names; absent when the hunk is located by its content alone. */
  readonly start?: number;
  readonly before: string[];
  readonly after: string[];
  /** One mark per payload line, in order: ' ' context, '-' removed, '+' added. */
  readonly ops: string[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/u;

function parseHunks(payload: string): Hunk[] | string {
  const hunks: Hunk[] = [];
  let open: { start: number; before: string[]; after: string[]; ops: string[] } | undefined;
  for (const raw of payloadLines(payload)) {
    const header = HUNK_HEADER.exec(raw);
    if (header) {
      open = { start: Number(header[1]), before: [], after: [], ops: [] };
      hunks.push(open);
      continue;
    }
    if (!open) {
      // File headers before the first hunk are tolerated; anything else is not a diff.
      if (
        raw === "" ||
        raw.startsWith("--- ") ||
        raw.startsWith("+++ ") ||
        raw.startsWith("diff ") ||
        raw.startsWith("index ")
      )
        continue;
      return `expected a hunk header like "@@ -1,3 +1,4 @@", got: ${quoteLine(raw)}`;
    }
    if (raw.startsWith("\\")) continue;
    const mark = raw[0];
    const line = raw.slice(1);
    if (mark === "+") {
      open.after.push(line);
      open.ops.push("+");
    } else if (mark === "-") {
      open.before.push(line);
      open.ops.push("-");
    } else if (mark === " ") {
      open.before.push(line);
      open.after.push(line);
      open.ops.push(" ");
    } else if (raw === "") {
      // A blank context line whose leading space was trimmed in transit.
      open.before.push("");
      open.after.push("");
      open.ops.push(" ");
    } else return `hunk line must start with ' ', '+' or '-': ${quoteLine(raw)}`;
  }
  // A trailing newline in the payload leaves one phantom blank context line on the last hunk.
  const last = hunks.at(-1);
  if (last && payload.endsWith("\n") && last.before.at(-1) === "" && last.after.at(-1) === "") {
    last.before.pop();
    last.after.pop();
    last.ops.pop();
  }
  return hunks.length === 0 ? "no hunks found" : hunks;
}

const matchesAt = (lines: readonly string[], at: number, block: readonly string[]): boolean =>
  at >= 0 &&
  at + block.length <= lines.length &&
  block.every((line, i) => lines[at + i]?.trimEnd() === line.trimEnd());

/** Applies a unified diff; each hunk's old side must be found exactly, or the whole patch is refused. */
export function applyPatch(text: string, payload: string, options: EditOptions = {}): EditOutcome {
  const hunks = parseHunks(payload);
  return typeof hunks === "string" ? refuse(hunks) : applyHunks(text, hunks, options);
}

/** Places every hunk by its content (and its declared line when it names one); any hunk that cannot be placed once refuses all. */
export function applyHunks(
  text: string,
  hunks: readonly Hunk[],
  options: EditOptions = {},
): EditOutcome {
  const source = splitLines(text);
  const placed: { at: number; hunk: Hunk; lines: readonly string[] }[] = [];
  for (const [index, hunk] of hunks.entries()) {
    const label = `hunk ${index + 1}`;
    if (hunk.before.length === 0) {
      // Pure insertion: the header's old start is the line it goes after.
      if (hunk.start === undefined)
        return refuse(`${label} has no context or removed lines to find its place by`);
      if (hunk.start > source.lines.length)
        return refuse(`${label} inserts past the end of the file`);
      placed.push({ at: hunk.start, hunk, lines: hunk.after });
      continue;
    }
    let found: number[] = [];
    for (let at = 0; at + hunk.before.length <= source.lines.length; at++) {
      if (matchesAt(source.lines, at, hunk.before)) found.push(at);
    }
    let fuzzy = false;
    if (found.length === 0 && options.fuzzy) {
      found = similarWindows(source.lines, hunk.before, options.fuzzy.threshold);
      fuzzy = true;
    }
    const declared = (hunk.start ?? 0) - 1;
    const exact = !fuzzy && found.includes(declared) ? declared : undefined;
    if (found.length === 0)
      return refuse(
        `${label} does not apply: its context and removed lines are not in the file (it changed, or the diff is wrong)`,
      );
    if (exact === undefined && found.length > 1) {
      return refuse(
        `${label} is ambiguous: it matches ${found.length} places; add more context lines`,
      );
    }
    const at = exact ?? Math.min(...found);
    if (!fuzzy) {
      placed.push({ at, hunk, lines: hunk.after });
      continue;
    }
    // Placed by similarity: keep the file's own context lines and apply only the - and + lines.
    const lines: string[] = [];
    let seen = 0;
    let added = 0;
    for (const op of hunk.ops) {
      if (op === "+") {
        lines.push(hunk.after[added++] as string);
        continue;
      }
      const have = source.lines[at + seen] as string;
      if (squash(have) !== squash(hunk.before[seen] as string))
        return refuse(
          `${label} does not apply: line ${at + seen + 1} of the file differs from the diff apart from whitespace`,
        );
      if (op === " ") {
        lines.push(have);
        added++;
      }
      seen++;
    }
    placed.push({ at, hunk, lines });
  }
  const ordered = placed.toSorted((a, b) => a.at - b.at);
  for (let i = 1; i < ordered.length; i++) {
    const before = ordered[i - 1];
    const here = ordered[i];
    if (before && here && here.at < before.at + before.hunk.before.length) {
      return refuse("hunks overlap; merge them into one");
    }
  }
  const lines = [...source.lines];
  for (const { at, hunk, lines: replacement } of ordered.toReversed())
    lines.splice(at, hunk.before.length, ...replacement);
  return {
    ok: true,
    text: joinLines(
      { ...source, finalNewline: source.finalNewline || source.lines.length === 0 },
      lines,
    ),
  };
}
