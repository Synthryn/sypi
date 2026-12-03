import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { visibleFiles } from "./gitignore.ts";

const GLOB_RESULTS = { min: 1, max: 1000 } as const;
const GLOB_SECONDS = { min: 1, max: 60 } as const;
let globMaxResults = 200;
let globTimeoutSeconds = 10;

/** The most paths one glob returns and the seconds it may walk; set once at start. */
export function setGlobLimits(limits: { maxResults?: number; timeoutSeconds?: number }): void {
  const { maxResults = globMaxResults, timeoutSeconds = globTimeoutSeconds } = limits;
  if (
    !Number.isSafeInteger(maxResults) ||
    maxResults < GLOB_RESULTS.min ||
    maxResults > GLOB_RESULTS.max ||
    !Number.isSafeInteger(timeoutSeconds) ||
    timeoutSeconds < GLOB_SECONDS.min ||
    timeoutSeconds > GLOB_SECONDS.max
  )
    throw new RangeError("glob limits out of bounds");
  globMaxResults = maxResults;
  globTimeoutSeconds = timeoutSeconds;
}

export function globLimits(): { readonly maxResults: number; readonly timeoutSeconds: number } {
  return { maxResults: globMaxResults, timeoutSeconds: globTimeoutSeconds };
}

export type GlobInput = {
  readonly callId: string;
  readonly pattern: string;
  /** Also match files and folders whose name starts with a dot. */
  readonly hidden: boolean;
  /** Leave out what git ignores. */
  readonly gitignore: boolean;
  readonly limit: number;
};

export type GlobResult = {
  readonly status: "completed";
  readonly operation: "glob";
  readonly pattern: string;
  readonly paths: readonly string[];
  readonly entriesVisited: number;
  /** More paths matched than `limit`, or the walk stopped early. */
  readonly truncated: boolean;
  readonly timedOut: boolean;
};

const KEYS = "callId,gitignore,hidden,limit,pattern";

export function validateGlob(candidate: unknown): asserts candidate is GlobInput {
  const input = candidate as GlobInput;
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).toSorted().join(",") !== KEYS ||
    typeof input.callId !== "string" ||
    !input.callId.trim() ||
    typeof input.hidden !== "boolean" ||
    typeof input.gitignore !== "boolean"
  )
    throw new TypeError("invalid glob arguments");
  if (
    typeof input.pattern !== "string" ||
    input.pattern.length === 0 ||
    input.pattern.length > 1024 ||
    input.pattern.includes("\0") ||
    input.pattern.includes("\\") ||
    input.pattern.startsWith("/") ||
    input.pattern.split("/").some((part) => part === "..")
  )
    throw new TypeError("glob pattern must be a relative pattern up to 1024 characters");
  if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > GLOB_RESULTS.max)
    throw new RangeError("glob limit out of bounds");
  globToRegExp(input.pattern);
}

const regexSource = (pattern: string, braces: boolean): string => {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i] as string;
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        // `**/` is any number of folders, including none; a trailing `**` is anything below.
        if (pattern[i + 2] === "/") {
          out += "(?:[^/]+/)*";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const end = pattern.indexOf("]", i + 2);
      if (end === -1) out += "\\[";
      else {
        const body = pattern.slice(i + 1, end);
        const negated = body[0] === "!" || body[0] === "^";
        out += `[${negated ? "^" : ""}${(negated ? body.slice(1) : body).replace(/[\\\]^]/gu, "\\$&")}]`;
        i = end;
      }
    } else if (c === "{" && braces) {
      const end = pattern.indexOf("}", i + 1);
      if (end === -1) out += "\\{";
      else {
        const options = pattern.slice(i + 1, end).split(",");
        out += `(?:${options.map((option) => regexSource(option, false)).join("|")})`;
        i = end;
      }
    } else out += c.replace(/[.*+?^${}()|[\]\\/-]/gu, "\\$&");
  }
  return out;
};

/**
 * A glob as a regular expression over workspace-relative paths with `/` separators. `*` and `?`
 * stay inside one name, `**` crosses folders, `[a-z]` and `{a,b}` work as usual. A pattern with no
 * `/` matches names at any depth.
 */
export function globToRegExp(pattern: string): RegExp {
  const anchored = pattern.includes("/") ? pattern.replace(/^\.\//u, "") : `**/${pattern}`;
  return new RegExp(`^${regexSource(anchored, true)}$`, "u");
}

/**
 * Walks `root` in name order and returns the paths matching `input.pattern`. Never follows links,
 * skips `excluded` names at any depth, and returns what it has once `timeoutSeconds` pass.
 */
export async function globWorkspace(
  root: string,
  input: GlobInput,
  excluded: readonly string[],
  signal?: AbortSignal,
  timeoutSeconds = globTimeoutSeconds,
): Promise<GlobResult> {
  validateGlob(input);
  const visible = input.gitignore ? await visibleFiles(root) : undefined;
  const matcher = globToRegExp(input.pattern);
  const deadline = Date.now() + timeoutSeconds * 1000;
  const paths: string[] = [];
  let entriesVisited = 0;
  let truncated = false;
  let timedOut = false;
  const stop = (): boolean => {
    if (Date.now() > deadline) {
      timedOut = true;
      truncated = true;
    } else if (paths.length > input.limit) truncated = true;
    return truncated;
  };
  async function walk(directory: string): Promise<void> {
    signal?.throwIfAborted();
    if (stop()) return;
    let entries = await readdir(join(root, directory), { withFileTypes: true });
    entries = entries
      .filter(
        (entry) =>
          !entry.isSymbolicLink() &&
          (entry.isDirectory() || entry.isFile()) &&
          !excluded.includes(entry.name) &&
          (input.hidden || !entry.name.startsWith(".")),
      )
      .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const withPath = entries.map((entry) => ({
      entry,
      path: directory ? `${directory}/${entry.name}` : entry.name,
    }));
    for (const { entry, path } of withPath) {
      if (stop()) return;
      entriesVisited += 1;
      if (visible && !(entry.isDirectory() ? visible.folders : visible.files).has(path)) continue;
      if (entry.isDirectory()) await walk(path);
      else if (matcher.test(path)) paths.push(path);
    }
  }
  await walk("");
  if (paths.length > input.limit) {
    paths.length = input.limit;
    truncated = true;
  }
  return {
    status: "completed",
    operation: "glob",
    pattern: input.pattern,
    paths,
    entriesVisited,
    truncated,
    timedOut,
  };
}

export const GLOB_DEFINITION = {
  type: "function",
  name: "glob",
  description:
    "List workspace file paths matching a glob pattern, in name order: * and ? stay inside one name, ** crosses folders, [a-z] and {a,b} work. A pattern without a / matches names at any depth. Skips dot-names unless hidden is true, skips files git ignores unless gitignore is false, never follows symlinks, and stops at limit paths or when its time runs out, marking the result truncated.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", minLength: 1, maxLength: 1024 },
      hidden: { type: ["boolean", "null"] },
      gitignore: { type: ["boolean", "null"] },
      limit: { type: ["integer", "null"], minimum: 1, maximum: 1000 },
    },
    required: ["pattern", "hidden", "gitignore", "limit"],
    additionalProperties: false,
  },
  strict: true,
};
