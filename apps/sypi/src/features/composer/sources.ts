import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { sypiHome } from "../../config/home.ts";
import type { ControlResult, RuntimeControl } from "../../runtime/control.ts";
import { listSkills, type SkillInfo } from "../../runtime/skills.ts";
import {
  argumentValues,
  type ArgumentKind,
  type ArgumentSources,
  type ArgumentValue,
} from "./arguments.ts";
import type { Reference } from "./references.ts";
import type { ModelEntry } from "../../runtime/models.ts";
import { helperModelSource } from "./helper-models.ts";
import { GitRefused, safeGit } from "../../../../../packages/runtime/src/commands/safe-git.ts";
import { realPath } from "../../../../../packages/protocol/src/real-path.ts";

export type { SkillInfo };

/** Where the prefix providers get their data; tests and the runtime swap these. */
export interface ComposerSources {
  /** Every workspace path, relative and `/`-separated; folders end with `/`. */
  paths(workspace: string, signal: AbortSignal): Promise<readonly string[]>;
  /** Whether the last listing of `workspace` stopped before it had every file. */
  cut?(workspace: string): boolean;
  skills(
    workspace: string,
    roots: readonly string[],
    signal: AbortSignal,
  ): Promise<readonly SkillInfo[]>;
  /**
   * Start `command` as the user's own shell command; its output streams into the transcript from
   * the runtime, so this resolves once the command started or was refused.
   */
  shell(command: string, options: { readonly addToContext: boolean }): Promise<ControlResult>;
  /** The values a command's argument can take (folders come from `paths`); absent: none are offered. */
  values?(kind: ArgumentKind, signal: AbortSignal): Promise<readonly ArgumentValue[]>;
  /** The issues and pull requests the repository offers; absent: `#` completes nothing. */
  references?(signal: AbortSignal): Promise<readonly Reference[]>;
  /** Counts one use of each skill in `ids` for `profile`; absent: uses are not counted. */
  skillsUsed?(profile: string, ids: readonly string[]): void;
  /** Models offered for helper approval (`^`); absent: none are offered or approved. */
  helperModels?: {
    list(signal: AbortSignal): Promise<readonly ModelEntry[]>;
    /** Keys of the session's approved models. */
    approvedKeys(sessionId: string): readonly string[];
    /** Approves the listed model with `key` for the session; resolves false when it is unknown. */
    approve(sessionId: string, key: string): Promise<boolean>;
    /** Takes an approved model back out; new helper work is refused it, runs already admitted keep it. */
    revoke(sessionId: string, key: string): void;
  };
}

const MAX_PATHS = 50_000;
const PATHS_TTL_MS = 3000;
const SKIPPED = new Set([".git", "node_modules"]);

const run = promisify(execFile);

/** Tracked and untracked-but-not-ignored files; `undefined` outside a git work tree. */
async function gitFiles(workspace: string): Promise<string[] | undefined> {
  try {
    const safe = await safeGit(workspace, [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
    ]);
    const { stdout } = await run("git", safe.args, {
      cwd: workspace,
      env: safe.env,
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.split("\0").filter(Boolean);
  } catch (error) {
    // Listing from disk instead would offer the files the repository ignores.
    return error instanceof GitRefused ? [] : undefined;
  }
}

/** shortcut: outside git only `.git` and `node_modules` are skipped, no ignore file is read. */
async function walk(workspace: string, cut: () => void): Promise<string[]> {
  const files: string[] = [];
  const visit = async (relative: string): Promise<void> => {
    const entries = await readdir(join(workspace, relative), { withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of entries) {
      if (SKIPPED.has(entry.name)) continue;
      if (files.length >= MAX_PATHS) return cut();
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

/**
 * The workspace's own files on disk, a skill catalog from skill folders and `sh -c` for `!`. The
 * directories the session added (`addedRoots`) list too, as absolute paths, so `@` completes and
 * attaches their files the way the runtime's tools address them.
 */
export function localSources(
  addedRoots: () => readonly string[] = () => [],
  /** SyPi's own state (this state directory, the SyPi home): never offered from an added root. */
  stateDirectory?: string,
  /** `git.enabled`: off, files are listed from disk and no git command runs. */
  useGit: () => boolean = () => true,
): ComposerSources {
  const guarded = [
    ...(stateDirectory === undefined ? [] : [stateDirectory]),
    sypiHome(),
    join(homedir(), ".sypi"),
  ].flatMap((path) => {
    try {
      return [path, realPath(path)];
    } catch {
      return [path];
    }
  });
  const hidden = (path: string): boolean =>
    guarded.some((state) => path === state || path.startsWith(`${state}/`));
  const cache = new Map<
    string,
    { at: number; paths: Promise<readonly string[]>; done?: readonly string[] }
  >();
  const cutShort = new Set<string>();
  const onDisk = (workspace: string): Promise<string[]> => {
    cutShort.delete(workspace);
    return walk(workspace, () => cutShort.add(workspace));
  };
  const listed = (workspace: string, signal: AbortSignal): Promise<readonly string[]> => {
    let cached = cache.get(workspace);
    if (cached === undefined || Date.now() - cached.at >= PATHS_TTL_MS) {
      const stale = cached?.done;
      const fresh: { at: number; paths: Promise<readonly string[]>; done?: readonly string[] } = {
        at: Date.now(),
        paths: (async () =>
          withFolders(
            (useGit() ? await gitFiles(workspace) : undefined) ?? (await onDisk(workspace)),
          ))(),
      };
      void fresh.paths.then((paths) => (fresh.done = paths)).catch(() => cache.delete(workspace));
      cache.set(workspace, fresh);
      // An older listing answers at once while the new one is made: the first `@` after a while
      // must not wait for a whole walk of the workspace.
      if (stale !== undefined) return Promise.resolve(stale);
      cached = fresh;
    }
    // The listing is shared; a cancelled caller stops waiting without cancelling it for others.
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    return Promise.race([cached.paths, aborted]);
  };
  return {
    cut: (workspace) => cutShort.has(workspace),
    async paths(workspace, signal) {
      const own = await listed(workspace, signal);
      const roots = addedRoots();
      if (roots.length === 0) return own;
      const added = await Promise.all(
        roots.map(async (root) => [
          `${root}/`,
          ...(await listed(root, signal))
            .map((path) => `${root}/${path}`)
            .filter((path) => !hidden(path.replace(/\/$/, ""))),
        ]),
      );
      return [...own, ...added.flat()];
    },
    skills: (workspace, roots, signal) => listSkills(workspace, roots, signal),
    // Running a command is the runtime's job (its grants and approvals decide): a connected
    // session supplies this; alone, the composer has nothing to run it with.
    shell: () => Promise.resolve({ ok: false, reason: "no runtime is connected to run commands" }),
  };
}

/**
 * The sources with the runtime behind them: `!` lines run by it. The control
 * moves with the session (a starting runtime has none of these yet), so it is asked at each use.
 */
export function runtimeSources(
  sources: ComposerSources,
  control: RuntimeControl,
  more: {
    readonly arguments?: ArgumentSources;
    readonly references?: ComposerSources["references"];
    readonly skillsUsed?: ComposerSources["skillsUsed"];
  } = {},
): ComposerSources {
  const { arguments: from, references, skillsUsed } = more;
  return {
    ...sources,
    shell: (command, options) => control.shell(command, options.addToContext),
    ...(from === undefined ? {} : { values: (kind) => argumentValues(kind, from) }),
    ...(references === undefined ? {} : { references }),
    ...(skillsUsed === undefined ? {} : { skillsUsed }),
    ...(from?.models === undefined ? {} : { helperModels: helperModelSource(from.models) }),
  };
}
