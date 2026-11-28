import { linesOf } from "../tool-cards/model.ts";

/** One change of one file: what the diff says about a run of lines, and the text on each side. */
export interface Hunk {
  /** The diff header line (`@@ -a,b +c,d @@`); built from the counts when the edit stated none. */
  readonly header: string;
  /** The body: every line behind its ` `, `-` or `+` mark. */
  readonly lines: readonly string[];
  readonly added: number;
  readonly removed: number;
  /** The first line of the changed text in the file after the edit; `undefined` when the edit gave no line numbers. */
  readonly line: number | undefined;
  /** The text before the edit: context and removed lines. */
  readonly before: string;
  /** The text after the edit: context and added lines. */
  readonly after: string;
}

export interface FileHunks {
  readonly path: string;
  readonly hunks: readonly Hunk[];
}

const countLines = (text: string): number => (text === "" ? 0 : text.split("\n").length);

const HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

function hunkOf(header: string | undefined, lines: readonly string[]): Hunk {
  const side = (marks: string): string =>
    lines
      .filter((line) => marks.includes(line[0] ?? " "))
      .map((line) => line.slice(1))
      .join("\n");
  const count = (mark: string): number => lines.filter((line) => line.startsWith(mark)).length;
  const added = count("+");
  const removed = count("-");
  const before = side(" -");
  const after = side(" +");
  const start = header === undefined ? undefined : HEADER.exec(header)?.[1];
  return {
    header: header ?? `@@ -1,${String(countLines(before))} +1,${String(countLines(after))} @@`,
    lines,
    added,
    removed,
    line: start === undefined ? undefined : Number(start),
    before,
    after,
  };
}

/**
 * The hunks of an edit's diff by file. A unified diff names its files and holds numbered hunks; an
 * edit stated as old and new text is bare `-`/`+` lines, which count as one hunk of `fallback`.
 */
export function hunksOf(diff: string, fallback: string): readonly FileHunks[] {
  const files: { path: string; hunks: Hunk[] }[] = [];
  let file = { path: fallback, hunks: [] as Hunk[] };
  files.push(file);
  let header: string | undefined;
  let body: string[] | undefined;
  const flush = (): void => {
    if (body !== undefined && body.length > 0) file.hunks.push(hunkOf(header, body));
    body = undefined;
    header = undefined;
  };
  const lines = linesOf(diff);
  lines.forEach((line, index) => {
    if (line.startsWith("--- ") && lines[index + 1]?.startsWith("+++ ")) {
      flush();
      return;
    }
    if (line.startsWith("+++ ") && lines[index - 1]?.startsWith("--- ")) {
      const path = line.slice(4).replace(/^b\//u, "").split("\t")[0] ?? "";
      if (file.hunks.length > 0 || file.path === "") {
        file = { path, hunks: [] };
        files.push(file);
      } else file.path = path;
      return;
    }
    if (line.startsWith("@@")) {
      flush();
      header = line;
      body = [];
      return;
    }
    const mark = line[0];
    if (body === undefined) {
      // Before any header, bare changes are one hunk; file preambles (`diff --git`, `index`) are not.
      if (mark !== "+" && mark !== "-") return;
      body = [];
    }
    if (mark === "\\") return;
    body.push(mark === " " || mark === "+" || mark === "-" ? line : ` ${line}`);
  });
  flush();
  return files.filter((entry) => entry.path !== "" && entry.hunks.length > 0);
}
