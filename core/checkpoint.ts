/**
 * sypi-core/checkpoint — working-tree snapshots in a SHADOW git repo under
 * `sypi/checkpoints/<slug>/` (git-dir = shadow dir, work-tree = the project
 * cwd). The project's own repository is never touched: no stash, no index of
 * theirs, no commit of theirs. Git runs through an injected runner, so the
 * engine has no idea who spawns processes for it.
 */
import { existsSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { CommandResult, CommandRunner } from "./git.ts";
import { projectDir } from "./paths.ts";

/** How many checkpoints a list or an index-style ref can reach back. */
export const CHECKPOINT_LIST_LIMIT = 20;

/** Max chars of stdout/stderr kept in a shadow-git failure message. */
const EXEC_OUTPUT_CLAMP = 500;

export interface CheckpointStoreConfig {
  listLimit: number;
  execOutputClamp: number;
}

const DEFAULT_STORE_CONFIG: CheckpointStoreConfig = {
  listLimit: CHECKPOINT_LIST_LIMIT,
  execOutputClamp: EXEC_OUTPUT_CLAMP,
};

/** Substring git prints (usually to stderr, version-dependent) when `add -A`
 * stages a nested repo's `.git` boundary as a gitlink. */
const EMBEDDED_REPO_MARKER = "embedded git repositor";

/**
 * checkpoint cannot snapshot a workspace root: the shadow repo's `git add -A`
 * trips over nested `.git` directories and stages them as gitlinks, which
 * then fails to commit cleanly. Rather than commit a misleading partial
 * snapshot, checkpoint refuses outright.
 */
export const NESTED_REPO_MESSAGE =
  "checkpoint: cannot snapshot - this directory contains nested git repositories " +
  "(a workspace root, not a single repo) - start sypi inside an individual repo " +
  "to enable checkpoints";

export type SnapshotOutcome =
  | { kind: "unchanged" }
  | { kind: "committed"; commit: string; files: number };

/** Which read-only source supplied a reverted file's content, or none did. */
export type RestoreFileOutcome =
  | { kind: "restored"; source: "checkpoint" | "HEAD" }
  | { kind: "missing" };

export interface CheckpointRow {
  shortid: string;
  subject: string;
  labels: string[];
}

/** True when cwd is a real directory a shadow repo can shadow. */
export function canSnapshot(cwd: string): boolean {
  try {
    return existsSync(cwd) && statSync(cwd).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A human-readable action label for the op that triggered an auto-snapshot, so
 * the list reads as an action timeline: `<tool> <op>` when the tool carries an
 * `op` param ("ast_edit apply"), else just the tool name ("write", "bash").
 */
export function deriveIntentLabel(toolName: string, input: Record<string, unknown>): string {
  const op = input["op"];
  return typeof op === "string" && op.trim() !== "" ? `${toolName} ${op.trim()}` : toolName;
}

/** Reject bookmark names git can't use as a ref; returns an error message or undefined when valid. */
export function validateLabel(label: string): string | undefined {
  const trimmed = label.trim();
  if (trimmed === "") return "label cannot be empty";
  if (/\s/.test(trimmed))
    return "label cannot contain whitespace — use dashes (e.g. before-refactor)";
  // Must start with a letter, then [A-Za-z0-9._/-]. Rejects a purely-numeric
  // label (resolveRef would read it as a list-index and restore the WRONG
  // commit) and any git-invalid ref char / leading dash (tag creation would
  // fail only after the snapshot was already committed).
  if (!/^[A-Za-z][A-Za-z0-9._/-]*$/.test(trimmed))
    return "label must start with a letter and use only letters, digits, . _ / -";
  return undefined;
}

/** Parse one `%h\t%s\t%D` log line, pulling bookmark (tag) names out of the ref decorations. */
export function parseCheckpointRow(line: string): CheckpointRow {
  const [shortid = "", subject = "", refs = ""] = line.split("\t");
  const labels = refs
    .split(",")
    .map((ref) => ref.trim())
    .filter((ref) => ref.startsWith("tag: "))
    .map((ref) => ref.slice("tag: ".length));
  return { shortid, subject, labels };
}

/** Trim and clamp exec output to a sane length for an error message. */
function clampOutput(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

/**
 * Format a failed shadow-git step into a message that is never empty: the
 * failing subcommand, its exit code, and both stdout and stderr (trimmed,
 * clamped) — `git add`/`git commit` warnings such as "adding embedded git
 * repository" often land on stdout, not stderr, so either stream alone can
 * be misleading or blank.
 */
export function shadowGitError(
  subcommand: string,
  result: CommandResult,
  outputClamp = EXEC_OUTPUT_CLAMP,
): Error {
  const stdout = clampOutput(result.stdout, outputClamp);
  const stderr = clampOutput(result.stderr, outputClamp);
  return new Error(
    `shadow ${subcommand} failed (exit ${result.code}, ` +
      `stdout: ${stdout === "" ? "(empty)" : stdout}, ` +
      `stderr: ${stderr === "" ? "(empty)" : stderr})`,
  );
}

/** True when a shadow `git add -A` warned about staging a nested repo as a gitlink. */
export function hasEmbeddedRepoWarning(add: CommandResult): boolean {
  return `${add.stdout}\n${add.stderr}`.toLowerCase().includes(EMBEDDED_REPO_MARKER);
}

/**
 * True when `git status --porcelain=v2` output lists a gitlink-mode (160000)
 * entry — the fallback signal for when `advice.addEmbeddedRepo` is configured
 * off and `git add -A` prints no warning text at all.
 */
export function hasGitlinkEntries(porcelainV2: string): boolean {
  return porcelainV2.split("\n").some((line) => / 160000 /.test(line));
}

/**
 * The shadow-repo operations, all serialized against one another: parallel tool
 * results share a single git index, so two concurrent `add -A` runs would stage
 * each other's work. Recording a snapshot anywhere else (a session entry, a UI)
 * is the caller's job — the engine only reports what it did.
 */
export class CheckpointStore {
  readonly #run: CommandRunner;
  readonly #cwd: string;
  readonly #config: () => CheckpointStoreConfig;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(
    run: CommandRunner,
    cwd: string,
    config: () => CheckpointStoreConfig = () => DEFAULT_STORE_CONFIG,
  ) {
    this.#run = run;
    this.#cwd = cwd;
    this.#config = config;
  }

  /** All shadow-repo git runs: git-dir = shadow dir, work-tree (and -C) = project cwd. */
  async #git(args: string[]): Promise<CommandResult> {
    const shadow = await this.#ensureShadow();
    return this.#run("git", [
      "-C",
      this.#cwd,
      "--git-dir",
      shadow,
      "--work-tree",
      this.#cwd,
      ...args,
    ]);
  }

  /** Shadow repo path for cwd, `git init`ed on first use. Never creates files in cwd. */
  async #ensureShadow(): Promise<string> {
    const shadow = projectDir("checkpoints", this.#cwd);
    if (existsSync(join(shadow, "HEAD"))) return shadow;
    const init = await this.#run("git", [
      "-C",
      this.#cwd,
      "--git-dir",
      shadow,
      "--work-tree",
      this.#cwd,
      "init",
    ]);
    if (init.code !== 0) throw shadowGitError("init", init, this.#config().execOutputClamp);
    return shadow;
  }

  #serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(work, work);
    this.#chain = next.catch(() => undefined);
    return next;
  }

  /** Commit the working tree, or report it unchanged. Refuses a workspace root. */
  snapshot(trigger: string): Promise<SnapshotOutcome> {
    return this.#serialize(async (): Promise<SnapshotOutcome> => {
      const add = await this.#git(["add", "-A"]);
      if (add.code !== 0) throw shadowGitError("add -A", add, this.#config().execOutputClamp);
      const status = await this.#git(["status", "--porcelain=v2"]);
      if (hasEmbeddedRepoWarning(add) || hasGitlinkEntries(status.stdout)) {
        throw new Error(NESTED_REPO_MESSAGE);
      }
      if (status.stdout.trim() === "") return { kind: "unchanged" };
      const files = status.stdout.trim().split("\n").length;
      const commit = await this.#git([
        "-c",
        "user.name=sypi",
        "-c",
        "user.email=sypi@checkpoint",
        "commit",
        "-m",
        `checkpoint (${trigger})`,
      ]);
      if (commit.code !== 0) throw shadowGitError("commit", commit, this.#config().execOutputClamp);
      const head = await this.#git(["rev-parse", "HEAD"]);
      return { kind: "committed", commit: head.stdout.trim(), files };
    });
  }

  /** Recent checkpoints, newest first. `%D` carries the bookmark decorations. */
  async list(): Promise<CheckpointRow[]> {
    const log = await this.#git(["log", "--format=%h%x09%s%x09%D", `-${this.#config().listLimit}`]);
    if (log.code !== 0 || log.stdout.trim() === "") return [];
    return log.stdout.trim().split("\n").map(parseCheckpointRow);
  }

  /** Shadow HEAD commit hash, or undefined when the repo has no commits yet. */
  async head(): Promise<string | undefined> {
    const head = await this.#git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    return head.code === 0 && head.stdout.trim() !== "" ? head.stdout.trim() : undefined;
  }

  /** Point a movable named bookmark (git tag) at a commit; `-f` moves an existing one. */
  label(name: string, commit: string): Promise<void> {
    return this.#serialize(async (): Promise<void> => {
      const tag = await this.#git(["tag", "-f", name, commit]);
      if (tag.code !== 0) throw shadowGitError("tag", tag, this.#config().execOutputClamp);
    });
  }

  /** Resolve a ref (list index, bookmark, or commit id) to a full commit hash. */
  async resolveRef(ref: string): Promise<string | undefined> {
    if (/^\d+$/.test(ref)) {
      const log = await this.#git(["log", "--format=%H", `-${this.#config().listLimit}`]);
      if (log.code !== 0) return undefined;
      return log.stdout.trim().split("\n")[Number(ref)];
    }
    const parsed = await this.#git(["rev-parse", "--verify", `${ref}^{commit}`]);
    return parsed.code === 0 ? parsed.stdout.trim() : undefined;
  }

  /** Revert the whole tree to `commit`; resolves with the number of files changed. */
  restoreFiles(commit: string): Promise<number> {
    return this.#serialize(async (): Promise<number> => {
      const diff = await this.#git(["diff", "--name-only", commit]);
      const files = diff.stdout.trim() === "" ? 0 : diff.stdout.trim().split("\n").length;
      const checkout = await this.#git(["checkout", commit, "--", "."]);
      if (checkout.code !== 0)
        throw shadowGitError("checkout", checkout, this.#config().execOutputClamp);
      return files;
    });
  }

  /**
   * Revert a single file using ONLY read-only git (`git show`) plus a direct
   * write — never `stash`/`checkout`/`reset` — so it works under deny policies
   * that block mutating git. Prefers the file's content at the last checkpoint
   * (shadow HEAD); falls back to the project repo's `git HEAD`. The HEAD lookup
   * runs from the file's own directory so it resolves inside a nested repo even
   * when the session cwd is a parent-of-repos workspace root.
   */
  async restoreFile(file: string): Promise<RestoreFileOutcome> {
    const abs = isAbsolute(file) ? resolve(file) : resolve(this.#cwd, file);
    const rel = relative(this.#cwd, abs);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error("checkpoint: file path must stay inside the working tree");
    }
    const head = await this.#git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.code === 0 && head.stdout.trim() !== "" && !rel.startsWith("..")) {
      const show = await this.#git(["show", `HEAD:${rel}`]);
      if (show.code === 0) {
        writeFileSync(abs, show.stdout);
        return { kind: "restored", source: "checkpoint" };
      }
    }
    // `HEAD:./<name>` resolves relative to the -C directory, so running git from
    // the file's own dir finds the enclosing (possibly nested) repo.
    const showHead = await this.#run("git", [
      "-C",
      dirname(abs),
      "show",
      `HEAD:./${basename(abs)}`,
    ]);
    if (showHead.code === 0) {
      writeFileSync(abs, showHead.stdout);
      return { kind: "restored", source: "HEAD" };
    }
    return { kind: "missing" };
  }
}
