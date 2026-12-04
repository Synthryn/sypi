import { GitError, git, run } from "./git.ts";
import type { Entry } from "./status.ts";

const L = "--literal-pathspecs";
const DIFF = ["-U3", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
const FILE_BYTES = 400_000;
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/u;
const WHOLE_HEADER =
  /^(new file mode|deleted file mode|old mode|new mode|similarity|rename |copy |Binary files|GIT binary patch)/mu;

/** `unstaged` is the working tree against the index; `staged` is the index against HEAD. */
export type Side = "unstaged" | "staged";

export interface Hunk {
  readonly oldStart: number;
  readonly newStart: number;
  /** Text after the closing `@@` (the enclosing function, usually). */
  readonly heading: string;
  /** Body lines with their `+`, `-`, ` ` or `\` marker. */
  readonly lines: readonly string[];
  /** How many `+` and `-` lines the hunk has; line selections number them 1..changed. */
  readonly changed: number;
  readonly added: number;
  readonly deleted: number;
}

export interface FileDiff {
  readonly path: string;
  readonly side: Side;
  readonly header: readonly string[];
  readonly hunks: readonly Hunk[];
  /** New, deleted, renamed, binary, mode-only and untracked files move as a whole, never by hunk or line. */
  readonly whole: boolean;
  readonly untracked: boolean;
  /** The exact git output; two reads with equal text show the same change. */
  readonly text: string;
}

/** Hunk text as the diff view draws it. */
export function hunkText(hunk: Hunk): string {
  const count = (marks: string) =>
    hunk.lines.filter((line) => marks.includes(line[0] ?? "\\")).length;
  return [
    `@@ -${hunk.oldStart},${count(" -")} +${hunk.newStart},${count(" +")} @@${hunk.heading}`,
    ...hunk.lines,
  ].join("\n");
}

export function parsePatch(path: string, side: Side, text: string): FileDiff {
  const rows = text.split("\n");
  if (rows.at(-1) === "") rows.pop();
  const first = rows.findIndex((row) => HUNK.test(row));
  const header = first < 0 ? rows : rows.slice(0, first);
  const hunks: Hunk[] = [];
  let open: { oldStart: number; newStart: number; heading: string; lines: string[] } | undefined;
  const close = () => {
    if (!open) return;
    const marks = (m: string) => open?.lines.filter((line) => line.startsWith(m)).length ?? 0;
    hunks.push({
      ...open,
      added: marks("+"),
      deleted: marks("-"),
      changed: marks("+") + marks("-"),
    });
    open = undefined;
  };
  for (const row of first < 0 ? [] : rows.slice(first)) {
    const at = HUNK.exec(row);
    if (at) {
      close();
      open = {
        oldStart: Number(at[1]),
        newStart: Number(at[2]),
        heading: at[3] ?? "",
        lines: [],
      };
    } else open?.lines.push(row);
  }
  close();
  return {
    path,
    side,
    header,
    hunks,
    whole: hunks.length === 0 || WHOLE_HEADER.test(header.join("\n")),
    untracked: false,
    text,
  };
}

/** Reads one file's diff for a side; an untracked file has no diff and is a whole-file entry. */
export async function readFileDiff(cwd: string, entry: Entry, side: Side): Promise<FileDiff> {
  if (side === "unstaged" && entry.worktree === "?")
    return {
      path: entry.path,
      side,
      header: [],
      hunks: [],
      whole: true,
      untracked: true,
      text: "untracked",
    };
  const ran = await git(
    cwd,
    [L, "diff", ...(side === "staged" ? ["--cached"] : []), ...DIFF, "--", entry.path],
    { maxBytes: FILE_BYTES },
  );
  if (ran.truncated)
    throw new GitError(`${entry.path} has a diff too large to review here; use git directly.`);
  return parsePatch(entry.path, side, ran.stdout);
}

/** `1-3,5` as a set of changed-line numbers; throws on anything outside `1..max`. */
export function parseSelection(text: string, max: number): Set<number> {
  const picked = new Set<number>();
  for (const part of text.split(",")) {
    const token = part.trim();
    if (token === "") continue;
    const range = /^(\d+)(?:\s*-\s*(\d+))?$/u.exec(token);
    const from = Number(range?.[1]);
    const to = Number(range?.[2] ?? range?.[1]);
    if (!range || from < 1 || to < from || to > max)
      throw new GitError(
        `"${token}" is not a changed line of this hunk; use numbers 1-${max} like 1-3,5.`,
      );
    for (let n = from; n <= to; n++) picked.add(n);
  }
  return picked;
}

/**
 * The patch that moves only the `picked` changed lines (all of the hunk when `picked` is undefined).
 * Forward patches (stage) turn unpicked removals into context and drop unpicked additions; reverse
 * patches (unstage, discard) turn unpicked additions into context and drop unpicked removals.
 */
export function selectionPatch(
  file: FileDiff,
  hunkIndex: number,
  picked: ReadonlySet<number> | undefined,
  reverse: boolean,
): string {
  const hunk = file.hunks[hunkIndex];
  if (!hunk) throw new GitError("That hunk no longer exists.");
  const out: string[] = [];
  let n = 0;
  let kept = false;
  let changes = 0;
  for (const line of hunk.lines) {
    const mark = line[0];
    if (mark === "\\") {
      if (kept) out.push(line);
      continue;
    }
    kept = true;
    if (mark === " ") out.push(line);
    else {
      n++;
      const chosen = picked === undefined || picked.has(n);
      const dropped = mark === (reverse ? "-" : "+");
      if (chosen) {
        out.push(line);
        changes++;
      } else if (dropped) kept = false;
      else out.push(` ${line.slice(1)}`);
    }
  }
  if (changes === 0) throw new GitError("Select at least one changed line.");
  const count = (marks: string) => out.filter((line) => marks.includes(line[0] ?? "\\")).length;
  return `${[
    ...file.header,
    `@@ -${hunk.oldStart},${count(" -")} +${hunk.newStart},${count(" +")} @@${hunk.heading}`,
    ...out,
  ].join("\n")}\n`;
}

async function apply(cwd: string, patch: string, flags: readonly string[]): Promise<void> {
  const ran = await run(cwd, [L, "apply", ...flags, "--recount", "--whitespace=nowarn", "-"], {
    input: patch,
    maxBytes: 4000,
  });
  if (ran.code !== 0)
    throw new GitError(
      `git could not apply that change (${ran.stderr.trim().slice(0, 600) || "unknown reason"}). Nothing was changed.`,
    );
}

export type Operation = "stage" | "unstage" | "discard";

/**
 * Applies one operation to the chosen lines of one hunk, or to the whole file for whole-file entries.
 * Discard reverse-applies only the selected lines to the working tree; it never resets or cleans.
 */
export async function operate(
  cwd: string,
  file: FileDiff,
  operation: Operation,
  hunkIndex: number,
  picked: ReadonlySet<number> | undefined,
): Promise<void> {
  if (operation === "stage" && file.side !== "unstaged") throw new GitError("Already staged.");
  if (operation === "unstage" && file.side !== "staged") throw new GitError("Not staged.");
  if (operation === "discard" && file.side !== "unstaged")
    throw new GitError("Only unstaged changes can be discarded.");
  if (file.whole) {
    if (operation === "discard")
      throw new GitError(
        "A new, deleted, renamed, binary or untracked file is not discarded here.",
      );
    if (operation === "stage") await git(cwd, [L, "add", "-A", "--", file.path]);
    else {
      const head = await run(cwd, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
      await git(
        cwd,
        head.code === 0
          ? [L, "restore", "--staged", "--", file.path]
          : [L, "rm", "--cached", "-q", "--", file.path],
      );
    }
    return;
  }
  const patch = selectionPatch(file, hunkIndex, picked, operation !== "stage");
  await apply(
    cwd,
    patch,
    operation === "stage" ? ["--cached"] : operation === "unstage" ? ["--cached", "-R"] : ["-R"],
  );
}
