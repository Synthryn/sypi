import { splitHunks } from "../../service/approval-hunks.ts";

/** Lines the agent has seen of one file at one revision: sorted half-open spans of zero-based line numbers. */
interface Seen {
  revision: string;
  spans: [number, number][];
}

const seen = new Map<string, Seen>();
const MAX_FILES = 4096;

export const seenKey = (sessionId: string, path: string): string => `${sessionId}\0${path}`;

const merge = (spans: [number, number][]): [number, number][] => {
  const out: [number, number][] = [];
  for (const span of spans.toSorted((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else out.push([span[0], span[1]]);
  }
  return out;
};

function record(key: string, revision: string): Seen {
  let entry = seen.get(key);
  if (entry?.revision !== revision) {
    entry = { revision, spans: [] };
    seen.delete(key);
    seen.set(key, entry);
    if (seen.size > MAX_FILES) seen.delete(seen.keys().next().value as string);
  }
  return entry;
}

/** The agent has seen lines `from` to `to` (zero-based, `to` exclusive) of the file at this revision. */
export function noteSeen(key: string, revision: string, from: number, to: number): void {
  const entry = record(key, revision);
  entry.spans = merge([...entry.spans, [from, to]]);
}

/** The agent read these `:lines` parts (one-based, inclusive; no parts means all) of the text of a file at this revision. */
export function noteRead(
  key: string,
  revision: string,
  text: string,
  parts: readonly (
    | { readonly from: number; readonly to?: number | null }
    | { readonly tail: number }
  )[],
): void {
  if (parts.length === 0) return noteSeenAll(key, revision);
  const total = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  for (const part of parts) {
    if ("tail" in part) noteSeen(key, revision, Math.max(0, total - part.tail), total);
    else noteSeen(key, revision, part.from - 1, Math.min(part.to ?? total, total));
  }
}

/** The agent has the whole file at this revision: it read it all or wrote it all. */
export const noteSeenAll = (key: string, revision: string): void =>
  noteSeen(key, revision, 0, Number.POSITIVE_INFINITY);

interface Change {
  readonly oldFrom: number;
  readonly oldTo: number;
  readonly newLength: number;
}

/** The changed runs between two texts, in file line numbers of the old text, first to last. */
function changes(before: string, after: string): Change[] {
  const set = splitHunks(before, after);
  const out: Change[] = [];
  for (const hunk of set?.hunks ?? []) {
    let at = hunk.oldStart - hunk.leading;
    let open: { oldFrom: number; oldTo: number; newLength: number } | undefined;
    for (const line of hunk.lines) {
      if (line.kind === " ") {
        if (open) out.push(open);
        open = undefined;
        at++;
        continue;
      }
      open ??= { oldFrom: at, oldTo: at, newLength: 0 };
      if (line.kind === "-") open = { ...open, oldTo: ++at };
      else open = { ...open, newLength: open.newLength + 1 };
    }
    if (open) out.push(open);
  }
  return out;
}

/** "12-14, 20": zero-based sorted lines as one-based ranges. */
function ranges(lines: readonly number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < lines.length;) {
    let j = i;
    while (lines[j + 1] === (lines[j] as number) + 1) j++;
    parts.push(
      i === j
        ? `${(lines[i] as number) + 1}`
        : `${(lines[i] as number) + 1}-${(lines[j] as number) + 1}`,
    );
    i = j + 1;
  }
  return parts.join(", ");
}

/**
 * The lines an edit from `before` to `after` changes that the agent has not seen at `revision`
 * (a removed line, or the line an insertion follows), as a refusal; undefined when all were seen.
 */
export function unseenChange(
  key: string,
  revision: string,
  before: string,
  after: string,
): string | undefined {
  const entry = seen.get(key);
  const spans = entry?.revision === revision ? entry.spans : [];
  const unseen = new Set<number>();
  for (const { oldFrom, oldTo } of changes(before, after)) {
    // An insertion has no old lines: the line it follows (or the first line, at the top) stands for it.
    const wanted =
      oldTo > oldFrom
        ? Array.from({ length: oldTo - oldFrom }, (_, i) => oldFrom + i)
        : [Math.max(0, oldFrom - 1)];
    for (const line of wanted)
      if (!spans.some(([from, to]) => line >= from && line < to)) unseen.add(line);
  }
  if (unseen.size === 0) return undefined;
  return `lines ${ranges([...unseen].toSorted((a, b) => a - b))} were not read this session, or the file changed since you read them; read them first`;
}

/** After an edit: what the agent saw moves with its lines, and the lines it wrote count as seen. */
export function noteEdited(
  key: string,
  oldRevision: string,
  newRevision: string,
  before: string,
  after: string,
): void {
  const old = seen.get(key);
  let spans: [number, number][] = old?.revision === oldRevision ? old.spans : [];
  for (const { oldFrom, oldTo, newLength } of changes(before, after).toReversed()) {
    const delta = newLength - (oldTo - oldFrom);
    const next: [number, number][] = [];
    for (const [from, to] of spans) {
      if (from < oldFrom) next.push([from, Math.min(to, oldFrom)]);
      if (to > oldTo) next.push([Math.max(from, oldTo) + delta, to + delta]);
    }
    next.push([oldFrom, oldFrom + newLength]);
    spans = merge(next);
  }
  seen.delete(key);
  record(key, newRevision).spans = spans;
}
