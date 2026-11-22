import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { listSkills, type SkillInfo } from "../../runtime/skills.ts";

export type { SkillInfo };

export type ShellResult =
  | { readonly ok: true; readonly output: string; readonly exitCode: number }
  | { readonly ok: false; readonly reason: string };

/** Where the prefix providers get their data; tests and the runtime swap these. */
export interface ComposerSources {
  /** Every workspace path, relative and `/`-separated; folders end with `/`. */
  paths(workspace: string, signal: AbortSignal): Promise<readonly string[]>;
  skills(
    workspace: string,
    roots: readonly string[],
    signal: AbortSignal,
  ): Promise<readonly SkillInfo[]>;
  /** Run `command` as the user's own shell command in `workspace`. */
  shell(command: string, workspace: string): Promise<ShellResult>;
}

const MAX_PATHS = 50_000;
const PATHS_TTL_MS = 3000;
const SKIPPED = new Set([".git", "node_modules"]);

const run = promisify(execFile);

/** Tracked and untracked-but-not-ignored files; `undefined` outside a git work tree. */
async function gitFiles(workspace: string): Promise<string[] | undefined> {
  try {
    const { stdout } = await run(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: workspace, maxBuffer: 64 * 1024 * 1024 },
    );
    return stdout.split("\0").filter(Boolean);
  } catch {
    return undefined;
  }
}

/** shortcut: outside git only `.git` and `node_modules` are skipped, no ignore file is read. */
async function walk(workspace: string): Promise<string[]> {
  const files: string[] = [];
  const visit = async (relative: string): Promise<void> => {
    const entries = await readdir(join(workspace, relative), { withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of entries) {
      if (files.length >= MAX_PATHS || SKIPPED.has(entry.name)) continue;
      const path = `${relative}${entry.name}`;
      if (entry.isDirectory()) await visit(`${path}/`);
      else files.push(path);
    }
  };
  await visit("");
  return files;
}

/** The files plus every folder that holds one, folders marked by a trailing `/`. */
function withFolders(files: readonly string[]): string[] {
  const folders = new Set<string>();
  for (const file of files) {
    for (let at = file.indexOf("/"); at >= 0; at = file.indexOf("/", at + 1)) {
      folders.add(file.slice(0, at + 1));
    }
  }
  return [...folders, ...files];
}

/** The workspace's own files on disk, a skill catalog from skill folders and `sh -c` for `!`. */
export function localSources(): ComposerSources {
  const cache = new Map<string, { at: number; paths: Promise<readonly string[]> }>();
  return {
    paths(workspace, signal) {
      let cached = cache.get(workspace);
      if (cached === undefined || Date.now() - cached.at >= PATHS_TTL_MS) {
        cached = {
          at: Date.now(),
          paths: (async () =>
            withFolders((await gitFiles(workspace)) ?? (await walk(workspace))))(),
        };
        cache.set(workspace, cached);
      }
      // The listing is shared; a cancelled caller stops waiting without cancelling it for others.
      const aborted = new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      return Promise.race([cached.paths, aborted]);
    },
    skills: (workspace, roots, signal) => listSkills(workspace, roots, signal),
    // The runtime has no user shell path yet: its command execution only serves admitted model work.
    shell: () =>
      Promise.resolve({
        ok: false,
        reason: "the runtime does not run user shell commands yet",
      }),
  };
}
