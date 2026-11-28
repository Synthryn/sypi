import { git } from "./scan.ts";

export interface Churn {
  /** Per file: commits that touched it and lines added plus deleted. */
  readonly files: ReadonlyMap<string, { commits: number; changed: number }>;
  /** Commits read in the window (merges and renames are not followed). */
  readonly commits: number;
  readonly days: number;
}

/** How often and how much each file changed in the last `days` days; undefined without git history. */
export function churnOf(workspace: string, days: number, maxCommits: number): Churn | undefined {
  const out = git(
    workspace,
    [
      "log",
      `--since=${days}.days.ago`,
      "--no-merges",
      "--no-renames",
      "--relative",
      "--numstat",
      "--format=%x01",
      "-n",
      String(maxCommits),
    ],
    30000,
  );
  if (out === undefined) return undefined;
  const files = new Map<string, { commits: number; changed: number }>();
  let commits = 0;
  for (const row of out.split("\n")) {
    if (row.startsWith("\u0001")) {
      commits += 1;
      continue;
    }
    const [added, deleted, ...rest] = row.split("\t");
    const path = rest.join("\t");
    if (path === "" || added === undefined || deleted === undefined) continue;
    const entry = files.get(path) ?? { commits: 0, changed: 0 };
    entry.commits += 1;
    // A binary file shows `-`: it changed, by no countable lines.
    entry.changed += (Number(added) || 0) + (Number(deleted) || 0);
    files.set(path, entry);
  }
  return { files, commits, days };
}
