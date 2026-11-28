import { git, run } from "../../git/src/git.ts";
import { readCommit, type Commit } from "./log.ts";

export interface Change {
  /** `A`dded, `M`odified, `D`eleted, `R`enamed, `C`opied or `T`ype changed. */
  readonly status: string;
  readonly path: string;
  /** The old name of a rename or copy. */
  readonly from: string;
  /** Lines added and removed; null for a binary file. */
  readonly added: number | null;
  readonly deleted: number | null;
}

export interface Detail {
  readonly commit: Commit;
  /** What the commit is compared with: its first parent, or the empty tree for a root commit. */
  readonly base: string;
  readonly changes: readonly Change[];
  readonly totalFiles: number;
  readonly added: number;
  readonly deleted: number;
}

const FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "-M"];
const MAX_BYTES = 400_000;

/** `-z --name-status` records: the status letter, then one path (two for a rename or copy). */
export function parseNameStatus(output: string): { status: string; path: string; from: string }[] {
  const tokens = output.split("\0");
  const out: { status: string; path: string; from: string }[] = [];
  for (let at = 0; at < tokens.length;) {
    const status = tokens[at++] ?? "";
    if (status === "") continue;
    const letter = status.slice(0, 1);
    if (letter === "R" || letter === "C") {
      const from = tokens[at++] ?? "";
      out.push({ status: letter, from, path: tokens[at++] ?? "" });
    } else out.push({ status: letter, from: "", path: tokens[at++] ?? "" });
  }
  return out;
}

const count = (text: string | undefined) => (text === "-" ? null : Number(text));

/** `-z --numstat` records by (new) path; `-` counts are a binary file. */
export function parseNumstat(output: string): Map<string, [number | null, number | null]> {
  const tokens = output.split("\0");
  const out = new Map<string, [number | null, number | null]>();
  for (let at = 0; at < tokens.length;) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/u.exec(tokens[at++] ?? "");
    if (!match) continue;
    let path = match[3] ?? "";
    if (path === "") {
      at += 1;
      path = tokens[at++] ?? "";
    }
    out.set(path, [count(match[1]), count(match[2])]);
  }
  return out;
}

async function baseOf(cwd: string, commit: Commit): Promise<string> {
  const parent = commit.parents[0];
  if (parent !== undefined) return parent;
  const empty = await run(cwd, ["hash-object", "-t", "tree", "--stdin"], { input: "" });
  return empty.stdout.trim();
}

/** A commit with the files it changed against its first parent. */
export async function readDetail(cwd: string, hash: string, maxFiles: number): Promise<Detail> {
  const commit = await readCommit(cwd, hash);
  const base = await baseOf(cwd, commit);
  const range = [base, commit.hash];
  const [status, numstat] = await Promise.all([
    git(cwd, ["diff", ...FLAGS, "--name-status", "-z", ...range, "--"], { maxBytes: MAX_BYTES }),
    git(cwd, ["diff", ...FLAGS, "--numstat", "-z", ...range, "--"], { maxBytes: MAX_BYTES }),
  ]);
  const counts = parseNumstat(numstat.stdout);
  const all = parseNameStatus(status.stdout).map(
    (entry): Change => ({
      ...entry,
      added: counts.get(entry.path)?.[0] ?? null,
      deleted: counts.get(entry.path)?.[1] ?? null,
    }),
  );
  return {
    commit,
    base,
    changes: all.slice(0, maxFiles),
    totalFiles: all.length,
    added: all.reduce((sum, change) => sum + (change.added ?? 0), 0),
    deleted: all.reduce((sum, change) => sum + (change.deleted ?? 0), 0),
  };
}

/** One file's change as a unified diff from its first hunk, cut at `maxBytes`. */
export async function readDiff(
  cwd: string,
  detail: Detail,
  change: Change,
  maxBytes: number,
): Promise<string> {
  const paths = change.from === "" ? [change.path] : [change.from, change.path];
  const ran = await git(cwd, ["diff", ...FLAGS, detail.base, detail.commit.hash, "--", ...paths], {
    maxBytes,
  });
  // Without a hunk (binary file, mode change) the git header is all there is to show.
  const text = ran.stdout.slice(ran.stdout.startsWith("@@") ? 0 : ran.stdout.indexOf("\n@@") + 1);
  return ran.truncated ? `${text}\n… diff cut at ${maxBytes} bytes` : text;
}
