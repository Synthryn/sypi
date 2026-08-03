/** Shadow-repository checkpoint engine over injected process and state seams. */
import { existsSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { projectStateDir } from "./state-paths.ts";

export const CHECKPOINT_LIST_LIMIT = 20;
const EXEC_OUTPUT_CLAMP = 500;
const EMBEDDED_REPO_MARKER = "embedded git repositor";

export interface CheckpointCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

export type CheckpointCommandRunner = (
  command: string,
  args: string[],
) => Promise<CheckpointCommandResult>;

/** Host-owned state lookup; inject to isolate a store from global state. */
export type CheckpointStatePath = (cwd: string) => string;

export interface CheckpointStoreConfig {
  readonly listLimit: number;
  readonly execOutputClamp: number;
}

const DEFAULT_STORE_CONFIG: CheckpointStoreConfig = {
  listLimit: CHECKPOINT_LIST_LIMIT,
  execOutputClamp: EXEC_OUTPUT_CLAMP,
};

export const NESTED_REPO_MESSAGE =
  "checkpoint: cannot snapshot - this directory contains nested git repositories " +
  "(a workspace root, not a single repo) - start sypi inside an individual repo " +
  "to enable checkpoints";

export type SnapshotOutcome =
  | { readonly kind: "unchanged" }
  | { readonly kind: "committed"; readonly commit: string; readonly files: number };

export type RestoreFileOutcome =
  | { readonly kind: "restored"; readonly source: "checkpoint" | "HEAD" }
  | { readonly kind: "missing" };

export interface CheckpointRow {
  readonly shortid: string;
  readonly subject: string;
  readonly labels: readonly string[];
}

export function canSnapshot(cwd: string): boolean {
  try {
    return existsSync(cwd) && statSync(cwd).isDirectory();
  } catch {
    return false;
  }
}

export function deriveIntentLabel(toolName: string, input: Record<string, unknown>): string {
  const op = input["op"];
  return typeof op === "string" && op.trim() !== "" ? `${toolName} ${op.trim()}` : toolName;
}

export function validateLabel(label: string): string | undefined {
  const trimmed = label.trim();
  if (trimmed === "") return "label cannot be empty";
  if (/\s/.test(trimmed))
    return "label cannot contain whitespace — use dashes (e.g. before-refactor)";
  if (!/^[A-Za-z][A-Za-z0-9._/-]*$/.test(trimmed)) {
    return "label must start with a letter and use only letters, digits, . _ / -";
  }
  return undefined;
}

export function parseCheckpointRow(line: string): CheckpointRow {
  const [shortid = "", subject = "", refs = ""] = line.split("\t");
  const labels = refs
    .split(",")
    .map((ref) => ref.trim())
    .filter((ref) => ref.startsWith("tag: "))
    .map((ref) => ref.slice("tag: ".length));
  return { shortid, subject, labels };
}

function clampOutput(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

export function shadowGitError(
  subcommand: string,
  result: CheckpointCommandResult,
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

export function hasEmbeddedRepoWarning(add: CheckpointCommandResult): boolean {
  return `${add.stdout}\n${add.stderr}`.toLowerCase().includes(EMBEDDED_REPO_MARKER);
}

export function hasGitlinkEntries(porcelainV2: string): boolean {
  return porcelainV2.split("\n").some((line) => / 160000 /.test(line));
}

function defaultStatePath(cwd: string): string {
  return projectStateDir("checkpoints", cwd);
}

export class CheckpointStore {
  readonly #run: CheckpointCommandRunner;
  readonly #cwd: string;
  readonly #config: () => CheckpointStoreConfig;
  readonly #statePath: CheckpointStatePath;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(
    run: CheckpointCommandRunner,
    cwd: string,
    config: () => CheckpointStoreConfig = () => DEFAULT_STORE_CONFIG,
    statePath: CheckpointStatePath = defaultStatePath,
  ) {
    this.#run = run;
    this.#cwd = cwd;
    this.#config = config;
    this.#statePath = statePath;
  }

  async #git(args: string[]): Promise<CheckpointCommandResult> {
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

  async #ensureShadow(): Promise<string> {
    const shadow = this.#statePath(this.#cwd);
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

  snapshot(trigger: string): Promise<SnapshotOutcome> {
    return this.#serialize(async (): Promise<SnapshotOutcome> => {
      const add = await this.#git(["add", "-A"]);
      if (add.code !== 0) throw shadowGitError("add -A", add, this.#config().execOutputClamp);
      const status = await this.#git(["status", "--porcelain=v2"]);
      if (hasEmbeddedRepoWarning(add) || hasGitlinkEntries(status.stdout))
        throw new Error(NESTED_REPO_MESSAGE);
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

  async list(): Promise<CheckpointRow[]> {
    const log = await this.#git(["log", "--format=%h%x09%s%x09%D", `-${this.#config().listLimit}`]);
    if (log.code !== 0 || log.stdout.trim() === "") return [];
    return log.stdout.trim().split("\n").map(parseCheckpointRow);
  }

  async head(): Promise<string | undefined> {
    const head = await this.#git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    return head.code === 0 && head.stdout.trim() !== "" ? head.stdout.trim() : undefined;
  }

  label(name: string, commit: string): Promise<void> {
    return this.#serialize(async (): Promise<void> => {
      const tag = await this.#git(["tag", "-f", name, commit]);
      if (tag.code !== 0) throw shadowGitError("tag", tag, this.#config().execOutputClamp);
    });
  }

  async resolveRef(ref: string): Promise<string | undefined> {
    if (/^\d+$/.test(ref)) {
      const log = await this.#git(["log", "--format=%H", `-${this.#config().listLimit}`]);
      if (log.code !== 0) return undefined;
      return log.stdout.trim().split("\n")[Number(ref)];
    }
    const parsed = await this.#git(["rev-parse", "--verify", `${ref}^{commit}`]);
    return parsed.code === 0 ? parsed.stdout.trim() : undefined;
  }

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

  async restoreFile(file: string): Promise<RestoreFileOutcome> {
    const abs = isAbsolute(file) ? resolve(file) : resolve(this.#cwd, file);
    const rel = relative(this.#cwd, abs);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error("checkpoint: file path must stay inside the working tree");
    }
    const head = await this.#git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.code === 0 && head.stdout.trim() !== "") {
      const show = await this.#git(["show", `HEAD:${rel}`]);
      if (show.code === 0) {
        writeFileSync(abs, show.stdout);
        return { kind: "restored", source: "checkpoint" };
      }
    }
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
