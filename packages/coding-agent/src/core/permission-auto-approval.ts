/** Fail-closed approval fast-path for the package-owned permission host. */
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { PermissionApprovalConfig } from "./permission-approval-provider.ts";
import { canonicalCommandText, type SimpleCommand } from "./permission-command-guard.ts";
import { globToRegExp, type PermissionQuery } from "./permission-rules.ts";
import { highRiskEgress, type QuarantineState } from "./permission-quarantine.ts";

const AUTO_APPROVE_TOOLS = new Set(["edit", "write"]);
const SAFE_LOCAL_COMMANDS: ReadonlySet<string> = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "find",
  "pwd",
  "echo",
  "which",
  "file",
  "stat",
  "tree",
  "cd",
  "mkdir",
  "cp",
  "mv",
  "touch",
  "node",
  "python",
  "python3",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "make",
  "just",
  "cargo",
  "go",
  "tsc",
  "vitest",
  "jest",
  "sed",
  "awk",
  "jq",
  "sort",
  "uniq",
  "cut",
]);
const GIT_SAFE_VERBS: ReadonlySet<string> = new Set([
  "status",
  "diff",
  "log",
  "show",
  "add",
  "commit",
  "stash",
  "branch",
  "checkout",
]);

function commandBase(word: string | undefined): string {
  return word === undefined ? "" : word.slice(word.lastIndexOf("/") + 1);
}

function realFromNearestAncestor(absolutePath: string): string {
  let ancestor = absolutePath;
  const tail: string[] = [];
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    tail.unshift(basename(ancestor));
    ancestor = parent;
  }
  const realAncestor = realpathSync(ancestor);
  return tail.length === 0 ? realAncestor : join(realAncestor, ...tail);
}

/** Symlink-aware containment. Any filesystem failure requires a prompt. */
export function permissionPathWithinCwd(path: string, cwd: string): boolean {
  try {
    const realBase = realpathSync(resolve(cwd));
    const absolutePath = isAbsolute(path) ? resolve(path) : resolve(realBase, path);
    const relativePath = relative(realBase, realFromNearestAncestor(absolutePath));
    return (
      relativePath !== "" &&
      !relativePath.startsWith(`..${sep}`) &&
      relativePath !== ".." &&
      !isAbsolute(relativePath)
    );
  } catch {
    return false;
  }
}

/** Symlink-aware glob match for an in-workspace approval target. */
export function permissionPathMatchesAutoApprove(
  globs: readonly string[],
  path: string,
  cwd: string,
): boolean {
  if (globs.length === 0 || !permissionPathWithinCwd(path, cwd)) return false;
  const absolutePath = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
  const relativePath = relative(resolve(cwd), absolutePath).split(sep).join("/");
  return globs.some(
    (glob) => globToRegExp(glob).test(relativePath) || globToRegExp(glob).test(path),
  );
}

function isSafeLocalCommand(commands: readonly SimpleCommand[]): boolean {
  const segments = commands.filter((command) => command.argv.length > 0);
  if (segments.length === 0) return false;
  return segments.every((command) => {
    if (command.dynamicCommand) return false;
    const name = commandBase(command.argv[0]);
    if (name !== "git") return SAFE_LOCAL_COMMANDS.has(name);
    const verb = canonicalCommandText(command).split(" ")[1];
    return verb !== undefined && GIT_SAFE_VERBS.has(verb);
  });
}

/**
 * Returns true only for an in-workspace write or local, non-egress command.
 *
 * `quarantine` is the session's taint state, and a tainted session skips every
 * fast path. Egress is gated once untrusted web/MCP text is in context, but a
 * silent in-workspace write is the same capability one step removed: injected
 * text can edit a build script, a hook, or a test the next command runs. Callers
 * without taint state must pass `{ tainted: true }` and take the prompt.
 */
export function canAutoApprovePermission(
  config: PermissionApprovalConfig,
  query: PermissionQuery,
  commands: readonly SimpleCommand[],
  cwd: string,
  quarantine: QuarantineState,
): boolean {
  if (quarantine.tainted) return false;
  if (query.path !== undefined && AUTO_APPROVE_TOOLS.has(query.tool)) {
    if (!permissionPathWithinCwd(query.path, cwd)) return false;
    return (
      config.posture !== "suggest" ||
      permissionPathMatchesAutoApprove(config.autoApprove, query.path, cwd)
    );
  }
  return (
    query.command !== undefined &&
    config.posture === "autopilot" &&
    isSafeLocalCommand(commands) &&
    highRiskEgress(query, commands) === undefined
  );
}
