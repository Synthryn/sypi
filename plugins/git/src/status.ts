export interface Entry {
  readonly path: string;
  /** Index (staged) and worktree status letters from `git status --porcelain`. */
  readonly index: string;
  readonly worktree: string;
  readonly conflicted: boolean;
}

/** Parses `git status --porcelain=v1 -z`; a rename or copy carries its source as an extra field. */
export function parseStatus(z: string): Entry[] {
  const fields = z.split("\0");
  const entries: Entry[] = [];
  for (let at = 0; at < fields.length; at++) {
    const field = fields[at] ?? "";
    if (field.length < 4) continue;
    const index = field[0] ?? " ";
    const worktree = field[1] ?? " ";
    if (index === "R" || index === "C") at++;
    entries.push({
      path: field.slice(3),
      index,
      worktree,
      conflicted:
        index === "U" ||
        worktree === "U" ||
        (index === "A" && worktree === "A") ||
        (index === "D" && worktree === "D"),
    });
  }
  return entries;
}
export const isStaged = (entry: Entry) =>
  entry.index !== " " && entry.index !== "?" && entry.index !== "!";

const WORDS: Record<string, string> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type changed",
  "?": "untracked",
};
/** What changed in the working tree, in words. */
export const label = (entry: Entry) => WORDS[entry.worktree] ?? "changed";
