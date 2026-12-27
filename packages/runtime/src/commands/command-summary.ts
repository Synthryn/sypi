import { isAbsolute, relative, sep } from "node:path";
import type { CommandAction } from "./command-review.ts";

/** POSIX single-quote style: a word with whitespace, quotes or nothing in it is quoted, so the line still reads as one word. */
export const shellWord = (word: string) =>
  word !== "" && !/[\s'"]/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** What a person reads to approve a command remotely: the command and where it runs (workspace-relative with `/`; outside it, absolute). */
export function commandApprovalSummary(action: CommandAction, workspace: string): string {
  const inside = relative(workspace, action.cwd);
  const cwd =
    inside === ""
      ? "."
      : inside.startsWith("..") || isAbsolute(inside)
        ? action.cwd
        : inside.split(sep).join("/");
  return `Run ${[action.executable, ...action.argv].map(shellWord).join(" ")} in ${cwd}`;
}
