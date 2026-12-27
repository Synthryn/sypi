import { runsWindows } from "./command-platform.ts";
import { commandName, foldCase, withoutGitGlobals } from "./compound-command.ts";

const isPath = (program: string): boolean =>
  program.includes("/") || (runsWindows() && program.includes("\\"));

/** One spelling per program path. On Windows `C:\\x.exe`, `c:/x` and Git bash's `/c/x` are one file. */
const samePath = (path: string): string =>
  runsWindows()
    ? path
        .replaceAll("\\", "/")
        .replace(/^([a-z]):/iu, "/$1")
        .toLowerCase()
        .replace(/\.(?:exe|com)$/u, "")
    : foldCase(path);

/**
 * Whether `piece` starts with the words of `pattern` (one argv prefix, program first). A program
 * written with a slash must be that exact path; a bare name matches whatever directory it runs from.
 * There is no regex or glob: every other word must be equal.
 */
export function matchesArgvPrefix(piece: readonly string[], pattern: string): boolean {
  const words = pattern.trim().split(/\s+/u);
  const [program, ...rest] = words;
  const [head, ...args] = piece;
  if (program === undefined || program === "" || head === undefined) return false;
  const sameProgram = isPath(program)
    ? samePath(program) === samePath(head)
    : commandName(program) === commandName(head);
  return sameProgram && rest.length <= args.length && rest.every((word, i) => args[i] === word);
}

/** Separates a deny entry's argv prefix from the reason the model is shown when it denies a command. */
const REASON_SEPARATOR = "=>";

/** One deny entry: `git push` alone, or `git push => use the review branch instead`. */
function parseDenyEntry(entry: string): { pattern: string; reason?: string } {
  const at = entry.indexOf(REASON_SEPARATOR);
  if (at === -1) return { pattern: entry.trim() };
  const reason = entry.slice(at + REASON_SEPARATOR.length).trim();
  return reason === ""
    ? { pattern: entry.slice(0, at).trim() }
    : { pattern: entry.slice(0, at).trim(), reason };
}

/**
 * The standing deny entry a command, or any command a shell script inside it starts, matches.
 * Evaluated before any allow grant or approval mode; `pieces` come from `commandPieces`.
 */
export function matchedDenyPattern(
  pieces: readonly (readonly string[])[],
  entries: readonly string[],
): { pattern: string; reason?: string } | undefined {
  return entries
    .map(parseDenyEntry)
    .find((entry) =>
      pieces.some((piece) => matchesArgvPrefix(withoutGitGlobals(piece), entry.pattern)),
    );
}
