import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeGitSync } from "@synthryn/sypi/sdk/process";

const LIMIT_MS = 30_000;
const git = (
  workspace: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  maxBuffer = 1 << 24,
  input?: string,
) => {
  // Snapshots hold the files' own bytes: no filter of the repository rewrites them.
  const safe = safeGitSync(workspace, args, { env: { ...process.env, ...env }, raw: true });
  return execFileSync("git", safe.args, {
    cwd: workspace,
    env: safe.env,
    timeout: LIMIT_MS,
    maxBuffer,
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
  });
};

/** Where git writes a snapshot's objects: a private folder, with the repository's own only read. */
function store(workspace: string, objects: string): NodeJS.ProcessEnv {
  const real = git(workspace, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
  return {
    GIT_OBJECT_DIRECTORY: objects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: real.toString().trim(),
  };
}

/** Bytes of the files a snapshot would have to copy: the changed and untracked ones. */
function dirtyBytes(workspace: string): number {
  return git(workspace, ["ls-files", "-z", "-m", "-o", "--exclude-standard", "--", "."])
    .toString()
    .split("\0")
    .reduce(
      (sum, path) =>
        sum + ((path && statSync(join(workspace, path), { throwIfNoEntry: false })?.size) || 0),
      0,
    );
}

/**
 * The working tree under `workspace` (tracked and untracked files, ignored ones left out) as a git
 * tree id, written through a private index and object folder so the repository is never touched.
 * Undefined outside a repository, past `maxBytes` of changes, or when git fails.
 */
export function workTree(workspace: string, objects: string, maxBytes: number): string | undefined {
  const folder = mkdtempSync(join(tmpdir(), "sypi-checkpoints-"));
  try {
    if (dirtyBytes(workspace) > maxBytes) return undefined;
    mkdirSync(objects, { recursive: true, mode: 0o700 });
    const index = join(folder, "index");
    const real = git(workspace, ["rev-parse", "--path-format=absolute", "--git-path", "index"])
      .toString()
      .trim();
    // A warm copy of the real index keeps unchanged files from being hashed again.
    if (existsSync(real)) {
      copyFileSync(real, index);
      // Git reads again only files as new as the index: a newer copy would hide a quick edit of the same size.
      const written = Math.floor(statSync(real).mtimeMs / 1000);
      utimesSync(index, written, written);
    }
    const env = { GIT_INDEX_FILE: index, ...store(workspace, objects) };
    git(workspace, ["add", "-A", "--", "."], env);
    return git(workspace, ["write-tree"], env).toString().trim();
  } catch {
    return undefined;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Paths (relative to the repository root) that differ between two trees. */
export function treeDiff(
  workspace: string,
  from: string,
  to: string,
  objects: string,
): string[] | undefined {
  try {
    const args = ["diff-tree", "-r", "--name-only", "-z", "--no-renames", "--relative", from, to];
    return git(workspace, args, store(workspace, objects))
      .toString()
      .split("\0")
      .filter((path) => path !== "");
  } catch {
    return undefined;
  }
}

/** A file in a tree: its bytes, null when absent, undefined when git could not read it. */
export type TreeBlob = Buffer | "too-large" | null | undefined;

/** About how much one `cat-file` run holds in memory. */
const BATCH_BYTES = 1 << 25;

/**
 * What each of `paths` holds in `tree`, "too-large" past `maxBytes`. A few git runs however many
 * paths there are: a command can change hundreds, and each run costs tens of milliseconds.
 */
export function treeBlobs(
  workspace: string,
  tree: string,
  paths: readonly string[],
  maxBytes: number,
  objects: string,
): Map<string, TreeBlob> {
  const blobs = new Map<string, TreeBlob>(paths.map((path) => [path, null]));
  if (paths.length === 0) return blobs;
  try {
    const env = store(workspace, objects);
    const wanted: { path: string; id: string; size: number }[] = [];
    const listed = git(workspace, ["ls-tree", "-z", "-l", tree, "--", ...paths], env);
    for (const line of listed.toString().split("\0")) {
      if (line === "") continue;
      const tab = line.indexOf("\t");
      const [, type, id = "", size] = line.slice(0, tab).split(/ +/u);
      const path = line.slice(tab + 1);
      if (type !== "blob") blobs.set(path, undefined);
      else if (Number(size) > maxBytes) blobs.set(path, "too-large");
      else wanted.push({ path, id, size: Number(size) });
    }
    for (let from = 0; from < wanted.length;) {
      let to = from;
      let room = 0;
      // Each answer is "<id> blob <size>\n<bytes>\n"; 128 covers all but the bytes.
      while (to < wanted.length && room < BATCH_BYTES) room += (wanted[to++]?.size ?? 0) + 128;
      const batch = wanted.slice(from, to);
      const ids = batch.map(({ id }) => `${id}\n`).join("");
      const out = git(workspace, ["cat-file", "--batch"], env, room, ids);
      let at = 0;
      for (const { path, size } of batch) {
        const start = out.indexOf("\n", at) + 1;
        blobs.set(path, out.subarray(start, start + size));
        at = start + size + 1;
      }
      from = to;
    }
  } catch {
    for (const path of paths) blobs.set(path, undefined);
  }
  return blobs;
}
