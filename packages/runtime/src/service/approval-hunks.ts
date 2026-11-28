import { createHash } from "node:crypto";

/** Unchanged lines shown around a hunk; two changes closer than twice this share one hunk. */
export const HUNK_CONTEXT = 3;
/** Edit-script steps Myers' search may take before the change is treated as one hunk. */
const MAX_STEPS = 1500;

export interface HunkLine {
  readonly kind: " " | "-" | "+";
  readonly text: string;
}

/**
 * One reviewable change: `before[oldStart, oldEnd)` becomes `after[newStart, newEnd)`. The lines
 * carry the context drawn around it and any unchanged lines between its changes.
 */
export interface Hunk {
  readonly oldStart: number;
  readonly oldEnd: number;
  readonly newStart: number;
  readonly newEnd: number;
  readonly lines: readonly HunkLine[];
  /** Unchanged lines drawn before the first change and after the last. */
  readonly leading: number;
  readonly trailing: number;
}

export interface HunkSet {
  readonly before: readonly string[];
  readonly after: readonly string[];
  readonly hunks: readonly Hunk[];
  /** Both texts end in a newline (or are empty), which `before` and `after` leave out. */
  readonly endsWithNewline: boolean;
  /** The two texts as given: choosing no hunk or every hunk gives one of them exactly. */
  readonly source: { readonly before: string; readonly after: string };
}

/** What the user kept of a change: the hunks to apply, and the new text they typed for some of them. */
export interface HunkSelection {
  readonly accepted: readonly number[];
  readonly edits: readonly { readonly hunk: number; readonly text: string }[];
}

type Step = "=" | "-" | "+";

/** The edit script from `a` to `b`, or `undefined` when it needs more than `MAX_STEPS` changes. */
function script(a: readonly string[], b: readonly string[]): Step[] | undefined {
  const n = a.length;
  const m = b.length;
  if (n === 0) return Array.from({ length: m }, () => "+" as const);
  if (m === 0) return Array.from({ length: n }, () => "-" as const);
  const limit = Math.min(n + m, MAX_STEPS);
  const offset = limit + 1;
  const reach = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= limit && found < 0; d++) {
    trace.push(reach.slice());
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && (reach[k - 1 + offset] ?? 0) < (reach[k + 1 + offset] ?? 0))
          ? (reach[k + 1 + offset] ?? 0)
          : (reach[k - 1 + offset] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      reach[k + offset] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return undefined;
  const steps: Step[] = [];
  let x = n;
  let y = m;
  for (let d = found; d >= 0; d--) {
    const before = trace[d] ?? reach;
    const k = x - y;
    const down =
      k === -d || (k !== d && (before[k - 1 + offset] ?? 0) < (before[k + 1 + offset] ?? 0));
    const previousK = down ? k + 1 : k - 1;
    const previousX = before[previousK + offset] ?? 0;
    const previousY = previousX - previousK;
    while (x > previousX && y > previousY) {
      steps.push("=");
      x--;
      y--;
    }
    if (d > 0) {
      steps.push(x === previousX ? "+" : "-");
      if (x === previousX) y--;
      else x--;
    }
  }
  return steps.toReversed();
}

const endsLine = (text: string): boolean => text === "" || text.endsWith("\n");

/** The lines of a text; the empty text has none. */
const linesOf = (text: string): string[] => (text === "" ? [] : text.split("\n"));

/** The hunks that turn `before` into `after`; `undefined` when they are the same text. */
export function splitHunks(before: string, after: string): HunkSet | undefined {
  if (before === after) return undefined;
  // Both ending in a newline: the empty line after it is not a line of the file.
  const eol = endsLine(before) && endsLine(after);
  const old = linesOf(eol ? before.slice(0, -1) : before);
  const next = linesOf(eol ? after.slice(0, -1) : after);
  let head = 0;
  while (head < old.length && head < next.length && old[head] === next[head]) head++;
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < next.length - head &&
    old[old.length - 1 - tail] === next[next.length - 1 - tail]
  )
    tail++;
  const middleOld = old.slice(head, old.length - tail);
  const middleNew = next.slice(head, next.length - tail);
  // shortcut: past the step bound the middle is one hunk, split finer when the files are smaller
  const steps =
    script(middleOld, middleNew) ??
    ([...middleOld.map(() => "-"), ...middleNew.map(() => "+")] as Step[]);
  // Changed runs as [oldStart, oldEnd, newStart, newEnd) in file coordinates.
  const runs: [number, number, number, number][] = [];
  let oldAt = head;
  let newAt = head;
  let open: [number, number, number, number] | undefined;
  for (const step of steps) {
    if (step === "=") {
      if (open !== undefined) runs.push(open);
      open = undefined;
      oldAt++;
      newAt++;
      continue;
    }
    open ??= [oldAt, oldAt, newAt, newAt];
    if (step === "-") open[1] = ++oldAt;
    else open[3] = ++newAt;
  }
  if (open !== undefined) runs.push(open);
  const merged: [number, number, number, number][] = [];
  for (const run of runs) {
    const last = merged.at(-1);
    if (last !== undefined && run[0] - last[1] <= 2 * HUNK_CONTEXT) {
      last[1] = run[1];
      last[3] = run[3];
    } else merged.push([...run]);
  }
  const hunks = merged.map(([oldStart, oldEnd, newStart, newEnd], index): Hunk => {
    const previousEnd = merged[index - 1]?.[1] ?? 0;
    const nextStart = merged[index + 1]?.[0] ?? old.length;
    const leading = Math.min(HUNK_CONTEXT, oldStart - previousEnd);
    const trailing = Math.min(HUNK_CONTEXT, nextStart - oldEnd);
    return {
      oldStart,
      oldEnd,
      newStart,
      newEnd,
      leading,
      trailing,
      lines: regionLines(old, next, { oldStart, oldEnd, newStart, newEnd }, leading, trailing),
    };
  });
  return { before: old, after: next, hunks, endsWithNewline: eol, source: { before, after } };
}

/** Lines of a region: the old and new text interleaved by an edit script of the region itself. */
function regionLines(
  old: readonly string[],
  next: readonly string[],
  region: { oldStart: number; oldEnd: number; newStart: number; newEnd: number },
  leading: number,
  trailing: number,
): HunkLine[] {
  const oldRegion = old.slice(region.oldStart, region.oldEnd);
  const newRegion = next.slice(region.newStart, region.newEnd);
  const steps =
    script(oldRegion, newRegion) ??
    ([...oldRegion.map(() => "-"), ...newRegion.map(() => "+")] as Step[]);
  const lines: HunkLine[] = old
    .slice(region.oldStart - leading, region.oldStart)
    .map((text) => ({ kind: " ", text }));
  let o = 0;
  let n = 0;
  for (const step of steps) {
    if (step === "=") {
      lines.push({ kind: " ", text: oldRegion[o++] ?? "" });
      n++;
    } else if (step === "-") lines.push({ kind: "-", text: oldRegion[o++] ?? "" });
    else lines.push({ kind: "+", text: newRegion[n++] ?? "" });
  }
  for (const text of old.slice(region.oldEnd, region.oldEnd + trailing))
    lines.push({ kind: " ", text });
  return lines;
}

/** The unified diff of every hunk, one `@@` header each. */
export function patchOf(path: string, set: HunkSet): string {
  const out = [`--- ${path}`, `+++ ${path}`];
  for (const hunk of set.hunks) {
    const oldCount = hunk.oldEnd - hunk.oldStart + hunk.leading + hunk.trailing;
    const newCount = hunk.newEnd - hunk.newStart + hunk.leading + hunk.trailing;
    out.push(
      `@@ -${hunk.oldStart - hunk.leading + 1},${oldCount} +${hunk.newStart - hunk.leading + 1},${newCount} @@`,
      ...hunk.lines.map((line) => `${line.kind}${line.text}`),
    );
  }
  return out.join("\n");
}

/** The new side of a hunk as the text a person edits: one string, lines joined by newlines. */
export const newText = (set: HunkSet, hunk: number): string =>
  (set.after.slice(set.hunks[hunk]?.newStart, set.hunks[hunk]?.newEnd) ?? []).join("\n");

/** Checks a selection against `count` hunks; `undefined` for duplicates, strays or non-integers. */
export function checkSelection(selection: unknown, count: number): HunkSelection | undefined {
  if (typeof selection !== "object" || selection === null) return undefined;
  const { accepted, edits } = selection as Record<string, unknown>;
  if (!Array.isArray(accepted) || !Array.isArray(edits)) return undefined;
  const valid = (value: unknown): value is number =>
    Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < count;
  if (!accepted.every(valid) || new Set(accepted).size !== accepted.length) return undefined;
  const seen = new Set<number>();
  const kept: { hunk: number; text: string }[] = [];
  for (const edit of edits as unknown[]) {
    if (typeof edit !== "object" || edit === null) return undefined;
    const { hunk, text } = edit as Record<string, unknown>;
    if (!valid(hunk) || typeof text !== "string" || !accepted.includes(hunk) || seen.has(hunk))
      return undefined;
    seen.add(hunk);
    kept.push({ hunk, text });
  }
  return {
    accepted: accepted.toSorted((a: number, b: number) => a - b),
    edits: kept.toSorted((a, b) => a.hunk - b.hunk),
  };
}

/** The file with only the accepted hunks applied, and the typed text in place of the edited ones. */
export function applySelection(set: HunkSet, selection: HunkSelection): string {
  if (selection.accepted.length === 0) return set.source.before;
  if (selection.accepted.length === set.hunks.length && selection.edits.length === 0)
    return set.source.after;
  const out: string[] = [];
  let at = 0;
  set.hunks.forEach((hunk, index) => {
    out.push(...set.before.slice(at, hunk.oldStart));
    const edit = selection.edits.find((item) => item.hunk === index);
    if (edit !== undefined) out.push(...linesOf(edit.text));
    else if (selection.accepted.includes(index))
      out.push(...set.after.slice(hunk.newStart, hunk.newEnd));
    else out.push(...set.before.slice(hunk.oldStart, hunk.oldEnd));
    at = hunk.oldEnd;
  });
  out.push(...set.before.slice(at));
  return out.length === 0 ? "" : out.join("\n") + (set.endsWithNewline ? "\n" : "");
}

/** Names exactly this approval's replacement and this selection; the decision must carry it back. */
export function selectionDigest(replacementDigest: string, selection: HunkSelection): string {
  const canonical = JSON.stringify([
    replacementDigest,
    selection.accepted,
    selection.edits.map((edit) => [edit.hunk, edit.text]),
  ]);
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

/** What the person decided, in words for the model: which hunks went in, which did not, what they changed. */
export function describeSelection(set: HunkSet, selection: HunkSelection): string {
  const all = set.hunks.map((_, index) => index);
  const rejected = all.filter((index) => !selection.accepted.includes(index));
  const edited = selection.edits.map((edit) => edit.hunk);
  const names = (list: readonly number[]): string =>
    list.map((i) => `#${i + 1} (line ${(set.hunks[i]?.oldStart ?? 0) + 1})`).join(", ");
  return [
    `The user reviewed your edit hunk by hunk and applied ${selection.accepted.length} of ${set.hunks.length} hunks; the file is not your full replacement.`,
    selection.accepted.length === 0 ? "" : `Applied: ${names(selection.accepted)}.`,
    rejected.length === 0
      ? ""
      : `Rejected by the user: ${names(rejected)}. Do not repeat them unasked.`,
    edited.length === 0
      ? ""
      : `The user changed the text of: ${names(edited)}. Read the file before editing it again.`,
  ]
    .filter((part) => part !== "")
    .join(" ");
}

/** A hunk as drawn in a patch: what the dock shows and the text a person may rewrite. */
export interface ShownHunk {
  /** The `@@ -a,b +c,d @@` row that opens the hunk. */
  readonly header: string;
  readonly lines: readonly HunkLine[];
  /** First line the hunk's change touches, one-based. */
  readonly line: number;
  readonly added: number;
  readonly removed: number;
  /** The hunk's new side without its context, lines joined by newlines. */
  readonly newText: string;
}

/** Reads the hunks back out of a patch `patchOf` wrote (or its masked copy), in order. */
export function readHunks(patch: string): ShownHunk[] {
  const groups: { start: number; header: string; lines: HunkLine[] }[] = [];
  for (const row of patch.split("\n")) {
    const header = /^@@ -(\d+)/u.exec(row);
    if (header !== null) groups.push({ start: Number(header[1]), header: row, lines: [] });
    else if (row[0] === " " || row[0] === "-" || row[0] === "+")
      groups.at(-1)?.lines.push({ kind: row[0], text: row.slice(1) });
  }
  return groups.map(({ start, header, lines }) => {
    const first = lines.findIndex((line) => line.kind !== " ");
    const last = lines.findLastIndex((line) => line.kind !== " ");
    const region = lines.slice(first, last + 1);
    return {
      header,
      lines,
      line: start + first,
      added: region.filter((line) => line.kind === "+").length,
      removed: region.filter((line) => line.kind === "-").length,
      newText: region
        .filter((line) => line.kind !== "-")
        .map((line) => line.text)
        .join("\n"),
    };
  });
}
