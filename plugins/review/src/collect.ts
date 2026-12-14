import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { Configuration } from "./config.ts";
import { GitError, isRevision, run } from "./git.ts";

export interface ChangedFile {
  /** Workspace-relative path with `/` separators. */
  readonly path: string;
  /** The file's unified diff (cut at `maxDiffBytes`). */
  readonly diff: string;
  readonly deleted: boolean;
}

export interface Collected {
  /** What is being reviewed, for the panel. */
  readonly source: string;
  /** The person's own request from `/review custom <request>`. */
  readonly request?: string;
  readonly files: readonly ChangedFile[];
  /** Changed files left out (binary, too big, over the file cap), with the reason. */
  readonly skipped: readonly { readonly path: string; readonly why: string }[];
}

const MAX_FILES = 200;
const MAX_NEW_FILE = 200_000;

/** The per-file chunks of a combined unified diff. */
export function splitDiff(
  text: string,
  limit: number,
): { files: ChangedFile[]; skipped: { path: string; why: string }[] } {
  const files: ChangedFile[] = [];
  const skipped: { path: string; why: string }[] = [];
  for (const chunk of text.split(/^(?=diff --git )/mu)) {
    if (!chunk.startsWith("diff --git ")) continue;
    const header = /^diff --git a\/(.+) b\/(.+)$/mu.exec(chunk);
    const after = /^\+\+\+ (?:b\/(.+)|\/dev\/null)$/mu.exec(chunk);
    const before = /^--- a\/(.+)$/mu.exec(chunk);
    const path = after?.[1] ?? before?.[1] ?? header?.[2];
    if (path === undefined || path.startsWith('"')) continue;
    if (/^Binary files /mu.test(chunk) || /^GIT binary patch/mu.test(chunk)) {
      skipped.push({ path, why: "binary" });
      continue;
    }
    if (!/^@@ /mu.test(chunk)) {
      skipped.push({ path, why: "no content change (mode or rename only)" });
      continue;
    }
    const cut = Buffer.byteLength(chunk) > limit;
    files.push({
      path,
      diff: cut
        ? `${Buffer.from(chunk).subarray(0, limit).toString("utf8")}\n… (diff cut)\n`
        : chunk,
      deleted: after !== null && after[1] === undefined,
    });
  }
  return { files, skipped };
}

/** A whole file as an all-added diff, for files git does not track or that were named for review. */
export function wholeFile(workspace: string, path: string, limit: number): ChangedFile | string {
  const full = resolve(workspace, path);
  const info = lstatSync(full, { throwIfNoEntry: false });
  if (!info?.isFile()) return "not a regular file";
  if (info.size > MAX_NEW_FILE) return "too large";
  const content = readFileSync(full);
  if (content.includes(0)) return "binary";
  const lines = content.toString("utf8").replace(/\n$/u, "").split("\n");
  const body = lines.map((line) => `+${line}`).join("\n");
  const diff = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${body}\n`;
  return {
    path,
    diff:
      Buffer.byteLength(diff) > limit
        ? `${Buffer.from(diff).subarray(0, limit).toString("utf8")}\n… (diff cut)\n`
        : diff,
    deleted: false,
  };
}

const lines = (out: string) => out.split("\n").filter((line) => line !== "");

/** The workspace-relative path when `arg` names an existing file or folder inside it. */
function insideWorkspace(workspace: string, arg: string): string | undefined {
  const full = resolve(workspace, arg);
  const rel = relative(workspace, full);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return lstatSync(full, { throwIfNoEntry: false }) ? rel.split("\\").join("/") : undefined;
}

/** Whether `ref` names a commit. Option-looking text never reaches git, and `--end-of-options` backs that up. */
async function isCommit(workspace: string, ref: string): Promise<boolean> {
  if (!isRevision(ref)) return false;
  const known = await run(workspace, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  return known.code === 0;
}

/**
 * `/review` arguments, first match wins: nothing = everything uncommitted; `staged`; `commit <rev>`
 * = that commit's own changes; `custom <request>` = everything uncommitted, reviewed against the
 * request; `<ref1> <ref2> [request]` = changes on ref2 since its common ancestor with ref1; an
 * existing path = changes there (or the whole file when unchanged); one ref = changes since the
 * common ancestor with HEAD, working tree included; anything else = a request about everything
 * uncommitted. A ref or path always wins over prompt text; `custom` forces a prompt, `./name`
 * forces a path and `refs/heads/name` forces a branch.
 */
export async function collect(
  workspace: string,
  argument: string,
  config: Configuration,
): Promise<Collected> {
  const custom = /^custom\s+(\S[\s\S]*)$/u.exec(argument.trim());
  let request = custom?.[1];
  const arg = custom ? "" : argument.trim();
  const top = await run(workspace, ["rev-parse", "--is-inside-work-tree"]);
  if (top.code !== 0 || top.stdout.trim() !== "true")
    throw new GitError("This folder is not inside a git repository.");
  const head = (await run(workspace, ["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
  const flags = ["--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames"];
  const uncommitted = head ? ["diff", "HEAD", ...flags] : ["diff", "--cached", ...flags];
  const isStaged = arg === "staged";
  const isCommitArg = /^commit\s+\S+$/u.test(arg);
  const pair = isStaged || isCommitArg ? null : /^(\S+)\s+(\S+)(?:\s+(\S[\s\S]*))?$/u.exec(arg);
  const range =
    pair && (await isCommit(workspace, pair[1] ?? "")) && (await isCommit(workspace, pair[2] ?? ""))
      ? pair
      : null;
  const path =
    arg === "" || isStaged || isCommitArg || range ? undefined : insideWorkspace(workspace, arg);
  const baseRef =
    !isStaged &&
    !range &&
    path === undefined &&
    /^\S+$/u.test(arg) &&
    (await isCommit(workspace, arg))
      ? arg
      : undefined;
  let source: string;
  let diffArgs: string[];
  let untracked = true;
  if (isStaged) {
    source = "staged changes";
    diffArgs = ["diff", "--cached", ...flags];
    untracked = false;
  } else if (isCommitArg) {
    const rev = arg.split(/\s+/u)[1] ?? "";
    if (!(await isCommit(workspace, rev))) throw new GitError(`"${rev}" is not a commit.`);
    source = `commit ${rev}`;
    diffArgs = ["show", "--format=", ...flags, "--end-of-options", rev];
    untracked = false;
  } else if (range) {
    const [, one = "", two = "", rest] = range;
    const base = await run(workspace, ["merge-base", "--end-of-options", one, two]);
    if (base.code !== 0) throw new GitError(`No common ancestor between ${one} and ${two}.`);
    source = `changes on ${two} since ${one}`;
    request = rest;
    diffArgs = ["diff", ...flags, "--end-of-options", `${one}...${two}`, "--"];
    untracked = false;
  } else if (path !== undefined) {
    source = path;
    diffArgs = [...uncommitted, "--", path];
  } else if (baseRef !== undefined) {
    const base = await run(workspace, ["merge-base", "--end-of-options", baseRef, "HEAD"]);
    if (base.code !== 0) throw new GitError(`No common ancestor between ${baseRef} and HEAD.`);
    source = `changes since ${baseRef}`;
    diffArgs = ["diff", ...flags, "--end-of-options", base.stdout.trim(), "--"];
  } else {
    source = "uncommitted changes";
    diffArgs = uncommitted;
    if (arg !== "") request = arg;
  }
  const diff = await run(workspace, diffArgs);
  if (diff.code !== 0) throw new GitError("git diff failed.");
  const { files, skipped } = splitDiff(diff.stdout, config.maxDiffBytes);
  const seen = new Set([...files, ...skipped].map((file) => file.path));
  const extra: string[] = [];
  if (config.includeUntracked && untracked) {
    const others = await run(workspace, [
      "ls-files",
      "--others",
      "--exclude-standard",
      ...(path === undefined ? [] : ["--", path]),
    ]);
    extra.push(...lines(others.stdout));
  }
  // A named file with no changes is reviewed whole.
  if (path !== undefined && files.length === 0 && skipped.length === 0) {
    const tracked = await run(workspace, ["ls-files", "--", path]);
    extra.push(...lines(tracked.stdout));
  }
  for (const name of extra.slice(0, MAX_FILES)) {
    if (seen.has(name)) continue;
    const whole = wholeFile(workspace, name, config.maxDiffBytes);
    if (typeof whole === "string") skipped.push({ path: name, why: whole });
    else files.push(whole);
  }
  return { source, ...(request ? { request } : {}), files: files.slice(0, MAX_FILES), skipped };
}

/** Packs files into at most `requests` batches of at most `limit` bytes; the rest is unreviewed. */
export function batches(
  files: readonly ChangedFile[],
  limit: number,
  requests: number,
): { batches: ChangedFile[][]; left: ChangedFile[] } {
  const out: ChangedFile[][] = [];
  const left: ChangedFile[] = [];
  let size = 0;
  for (const file of files) {
    const bytes = Buffer.byteLength(file.diff);
    if (out.length > 0 && size + bytes <= limit) {
      out.at(-1)?.push(file);
      size += bytes;
    } else if (out.length < requests) {
      out.push([file]);
      size = bytes;
    } else left.push(file);
  }
  return { batches: out, left };
}
