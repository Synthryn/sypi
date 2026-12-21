import { fileURLToPath } from "node:url";
import {
  BUDGET,
  OVERSIZE,
  int,
  list,
  obj,
  size,
  str,
  type Obj,
  type Source,
  type Workspace,
} from "./shape.ts";
import { plural } from "@synthryn/sypi/sdk/host";

/** One text replacement: where it is (UTF-16 offsets into the file) and the text either side. */
export interface Edit {
  path: string;
  start: number;
  length: number;
  oldText: string;
  newText: string;
}

const CONTEXT = 2;
const marked = (marker: string, lines: string[]) =>
  lines.map((line) => `${marker}${line.replace(/\r$/u, "")}`);
const DIFF_CHARS = 6000;

/** Edits from the bundled service (already offsets) or from a language server's WorkspaceEdit. */
export function editsOf(raw: unknown, ws: Workspace): Edit[] {
  if (Array.isArray(raw)) {
    return raw.flatMap((item): Edit[] => {
      const edit = obj(item);
      const [file, start, length] = [
        str(edit?.["file"]),
        int(edit?.["start"]),
        int(edit?.["length"]),
      ];
      if (!edit || file === "" || start === undefined || length === undefined) return [];
      return [
        {
          path: ws.path(file),
          start,
          length,
          oldText: str(edit["oldText"]),
          newText: str(edit["newText"]),
        },
      ];
    });
  }
  const workspaceEdit = obj(raw);
  if (!workspaceEdit) return [];
  const groups = Object.entries(obj(workspaceEdit["changes"]) ?? {}).map(
    ([uri, edits]): [string, unknown[]] => [uri, list(edits)],
  );
  for (const change of list(workspaceEdit["documentChanges"])) {
    const document = obj(change);
    const uri = str(obj(document?.["textDocument"])?.["uri"]);
    if (uri === "") throw new Error("Unsupported file operation in language server edit");
    groups.push([uri, list(document?.["edits"])]);
  }
  return groups.flatMap(([uri, edits]) => {
    const file = fileURLToPath(uri);
    const source = ws.source(file);
    return edits.flatMap((item): Edit[] => {
      const edit = obj(item);
      const range = obj(edit?.["range"]);
      const [from, to] = [obj(range?.["start"]), obj(range?.["end"])];
      const [a, b, c, d] = [
        int(from?.["line"]),
        int(from?.["character"]),
        int(to?.["line"]),
        int(to?.["character"]),
      ];
      if (!edit || a === undefined || b === undefined || c === undefined || d === undefined)
        return [];
      const start = source.offset(a, b);
      const end = Math.max(source.offset(c, d), start);
      return [
        {
          path: ws.path(file),
          start,
          length: end - start,
          oldText: source.text.slice(start, end),
          newText: str(edit["newText"]),
        },
      ];
    });
  });
}

interface Cluster {
  lo: number;
  hi: number;
  edits: Edit[];
}

/** One file's edits as hunks: nearby edits share a hunk, each hunk carries a little context. */
function hunksOf(source: Source, edits: Edit[]): string[] {
  const rows = source.rows.at(-1) === "" ? source.rows.length - 1 : source.rows.length;
  const clusters: Cluster[] = [];
  let reached = -1;
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    if (edit.start < reached) continue;
    reached = edit.start + edit.length;
    const first = source.line(edit.start);
    const last = source.line(Math.max(edit.start, reached - 1));
    const current = clusters.at(-1);
    if (current && first <= current.hi + 2 * CONTEXT) {
      current.hi = Math.max(current.hi, last);
      current.edits.push(edit);
    } else clusters.push({ lo: first, hi: last, edits: [edit] });
  }
  let delta = 0;
  const hunks: string[] = [];
  for (const cluster of clusters) {
    const lo = Math.max(0, cluster.lo - CONTEXT);
    const hi = Math.min(rows - 1, cluster.hi + CONTEXT);
    if (hi < lo) continue;
    const [from, to] = [source.start(lo), source.end(hi)];
    let changed = "";
    let cursor = from;
    for (const edit of cluster.edits) {
      changed += source.text.slice(cursor, edit.start) + edit.newText;
      cursor = edit.start + edit.length;
    }
    changed += source.text.slice(cursor, to);
    const before = source.text.slice(from, to).split("\n");
    const after = changed.split("\n");
    let head = 0;
    while (head < before.length && head < after.length && before[head] === after[head]) head++;
    let tail = 0;
    while (
      tail < before.length - head &&
      tail < after.length - head &&
      before[before.length - 1 - tail] === after[after.length - 1 - tail]
    )
      tail++;
    hunks.push(
      [
        `@@ -${String(lo + 1)},${String(before.length)} +${String(lo + 1 + delta)},${String(after.length)} @@`,
        ...marked(" ", before.slice(0, head)),
        ...marked("-", before.slice(head, before.length - tail)),
        ...marked("+", after.slice(head, after.length - tail)),
        ...marked(" ", before.slice(before.length - tail)),
      ].join("\n"),
    );
    delta += after.length - before.length;
  }
  return hunks;
}

/** A unified diff of the edits, cut at a hunk boundary once it would exceed `limit` characters. */
export function diffOf(
  edits: Edit[],
  source: (path: string) => Source,
  limit: number,
): { text: string; cut: boolean } {
  const byPath = new Map<string, Edit[]>();
  for (const edit of edits) byPath.set(edit.path, [...(byPath.get(edit.path) ?? []), edit]);
  const parts: string[] = [];
  let length = 0;
  for (const [path, group] of [...byPath].toSorted((a, b) => a[0].localeCompare(b[0]))) {
    const head = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}`;
    const hunks = hunksOf(source(path), group);
    for (const [at, hunk] of hunks.entries()) {
      const piece = at === 0 ? `${head}\n${hunk}` : hunk;
      if (length + piece.length > limit) return { text: parts.join("\n"), cut: true };
      parts.push(piece);
      length += piece.length + 1;
    }
  }
  return { text: parts.join("\n"), cut: false };
}

/**
 * A rename or refactor as a card result: the diff to read and the exact edits to apply. The edits are
 * never shortened (a partial rename would corrupt code), so a proposal too large for the host fails.
 */
export function proposal(label: string, type: string, unsorted: Edit[], ws: Workspace): Obj {
  const edits = unsorted.toSorted((a, b) => a.path.localeCompare(b.path) || a.start - b.start);
  const files = new Set(edits.map((edit) => edit.path)).size;
  const base = {
    type,
    summary: `${label}: ${edits.length === 0 ? "no edits" : `${plural(edits.length, "edit")} in ${plural(files, "file")}`}`,
    count: edits.length,
    edits,
  };
  const room = Math.floor((BUDGET - size(base)) / 2);
  if (room < 0) throw new Error(OVERSIZE);
  const diff = diffOf(edits, (path) => ws.source(path), Math.min(DIFF_CHARS, room));
  return { ...base, text: diff.text, truncated: diff.cut };
}
