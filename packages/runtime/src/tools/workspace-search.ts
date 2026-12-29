import type { Dirent } from "node:fs";
import { opendir } from "node:fs/promises";
import { join } from "node:path";
import {
  MAX_FILE_SEARCH_RESULTS,
  validateFileSearchQuery,
  validateFileSearchResultLimit,
} from "./file-search.ts";
import { isDeniedPath } from "./denied-paths.ts";
import { visibleFiles } from "./gitignore.ts";
import type { ManagedFileToolResult } from "./managed-files/types.ts";

export type WorkspaceSearchInput = {
  readonly callId: string;
  readonly query: string;
  readonly excludes: readonly string[];
  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly maxResults: number;
  /** The query is a regular expression (JavaScript syntax, Unicode mode) instead of literal text. */
  readonly regex?: true;
  readonly caseInsensitive?: true;
  /** Lines of context to return before and after each matching line. */
  readonly before?: number;
  readonly after?: number;
  /** Leave out files git ignores. */
  readonly gitignore?: true;
  /** Matches to skip, for paging through a long result. */
  readonly skip?: number;
  /** Search only this folder, relative to the workspace. */
  readonly path?: string;
  /** Continue after this file, in name order: the `resumeAfter` of a cut result. */
  readonly resumeAfter?: string;
};

const OPTIONAL_KEYS = [
  "after",
  "before",
  "caseInsensitive",
  "gitignore",
  "path",
  "regex",
  "resumeAfter",
  "skip",
];
const REQUIRED_KEYS = ["callId", "excludes", "maxBytes", "maxFiles", "maxResults", "query"];
const MAX_CONTEXT_LINES = 20;
const MAX_SKIP = 10_000;

let searchExcludeDefaults: readonly string[] = [".git", ".hg", ".svn", "node_modules"];
const SEARCH_DEFAULTS = { regex: true, gitignore: true };

/** The directories every workspace search skips, before any configured or requested ones. */
export const defaultSearchExcludes = (): readonly string[] => searchExcludeDefaults;

/** Whether regular expressions may be searched, and whether git-ignored files are left out unless asked otherwise. */
export function setSearchDefaults(defaults: { regex?: boolean; gitignore?: boolean }): void {
  Object.assign(SEARCH_DEFAULTS, defaults);
}

export const searchDefaults = (): Readonly<typeof SEARCH_DEFAULTS> => SEARCH_DEFAULTS;

export function searchExclusions(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    value.some(
      (item) =>
        typeof item !== "string" ||
        item.length === 0 ||
        item.length > 1024 ||
        item.includes("\\") ||
        item.startsWith("/") ||
        item.split("/").some((part) => !part || part === "." || part === ".."),
    )
  )
    throw new TypeError("search exclusions must be up to 100 relative file or directory paths");
  return Object.freeze([...value]) as readonly string[];
}

/** Replaces the directories every workspace search skips; set once at start. */
export function setDefaultSearchExcludes(value: readonly string[]): void {
  searchExcludeDefaults = searchExclusions(value);
}

const absentOrTrue = (value: unknown): boolean => value === undefined || value === true;

export function validateWorkspaceSearch(
  candidate: unknown,
): asserts candidate is WorkspaceSearchInput {
  // The checks below are the validation; the type only names the fields they read.
  const input = candidate as WorkspaceSearchInput;
  if (
    !input ||
    typeof input !== "object" ||
    !Object.keys(input).every(
      (key) => REQUIRED_KEYS.includes(key) || OPTIONAL_KEYS.includes(key),
    ) ||
    !REQUIRED_KEYS.every((key) => Object.hasOwn(input, key)) ||
    ![input.regex, input.caseInsensitive, input.gitignore].every(absentOrTrue) ||
    typeof input.callId !== "string" ||
    !input.callId.trim()
  )
    throw new TypeError("invalid workspace search arguments");
  for (const [value, maximum] of [
    [input.before, MAX_CONTEXT_LINES],
    [input.after, MAX_CONTEXT_LINES],
    [input.skip, MAX_SKIP],
  ] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > maximum))
      throw new RangeError("workspace search option out of bounds");
  }
  validateFileSearchQuery(input.query);
  searchExclusions(input.excludes);
  // The same shape as an exclusion: relative, with no `..`, so neither can point outside.
  searchExclusions([input.path, input.resumeAfter].filter((value) => value !== undefined));
  validateFileSearchResultLimit(input.maxResults);
  for (const [value, maximum] of [
    [input.maxFiles, 1000],
    [input.maxBytes, 8 * 1024 * 1024],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
      throw new RangeError("workspace search limit out of bounds");
  }
}

export type WorkspaceSearchResult = {
  readonly status: "completed";
  readonly operation: "workspace-search";
  readonly exclusions: readonly string[];
  readonly entriesVisited: number;
  readonly filesScanned: number;
  readonly bytesRead: number;
  readonly matches: readonly SearchMatch[];
  readonly diagnostics: readonly { readonly path: string; readonly reason: string }[];
  readonly truncated: boolean;
  /** Pass as `offset` to continue after the last match returned, when the page is full. */
  readonly nextOffset?: number;
  /** Pass as `resumeAfter` to continue, when the file or byte limit cut the search short. */
  readonly resumeAfter?: string;
};

type SearchMatch = {
  readonly path: string;
  readonly offset: number;
  /** Present for regular-expression, case-insensitive and context searches. */
  readonly line?: number;
  readonly text?: string;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
};

export type FileSearchMode = {
  readonly regex: boolean;
  readonly caseInsensitive: boolean;
  readonly before: number;
  readonly after: number;
};

export async function searchWorkspace(
  root: string,
  input: WorkspaceSearchInput,
  configuredExcludes: readonly string[],
  search: (input: {
    callId: string;
    path: string;
    query: string;
    range: { offset: number; length: number };
    maxResults: number;
    mode?: FileSearchMode;
  }) => Promise<ManagedFileToolResult>,
  checkDirectory: (path: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<WorkspaceSearchResult> {
  validateWorkspaceSearch(input);
  const exclusions = [
    ...new Set([...searchExcludeDefaults, ...configuredExcludes, ...input.excludes]),
  ];
  const skip = input.skip ?? 0;
  const limit = skip + input.maxResults;
  // Literal, case-sensitive, context-free searches keep the byte scan; the rest read text.
  const mode: FileSearchMode | undefined =
    input.regex || input.caseInsensitive || input.before || input.after
      ? {
          regex: input.regex === true,
          caseInsensitive: input.caseInsensitive === true,
          before: input.before ?? 0,
          after: input.after ?? 0,
        }
      : undefined;
  const visible = input.gitignore ? await visibleFiles(root) : undefined;
  const matches: SearchMatch[] = [];
  const diagnostics: { path: string; reason: string }[] = [];
  let entriesVisited = 0;
  let filesScanned = 0;
  let bytesRead = 0;
  let truncated = false;
  // Files (and anything else that is not a folder) taken up, which is what maxFiles bounds.
  let filesTried = 0;
  let done: string | undefined;
  // The folder is reached by walking to it, so exclusions, ignore rules and link refusals apply to
  // it as to any other, under the names the disk has.
  const scope = input.path?.split("/") ?? [];
  let reachedScope = scope.length === 0;
  const resume = input.resumeAfter?.split("/") ?? [];
  async function visit(directory: string, depth: number, resuming: boolean): Promise<void> {
    const absolute = join(root, directory);
    signal?.throwIfAborted();
    await checkDirectory(directory);
    signal?.throwIfAborted();
    const handle = await opendir(absolute);
    try {
      await checkDirectory(directory);
      signal?.throwIfAborted();
    } catch (error) {
      await handle.close();
      throw error;
    }
    // Name order, so a repeated or paged search sees the same sequence.
    const entries: Dirent[] = [];
    for await (const entry of handle) entries.push(entry);
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      signal?.throwIfAborted();
      await checkDirectory(directory);
      signal?.throwIfAborted();
      if (depth < scope.length && (entry.name !== scope[depth] || !entry.isDirectory())) continue;
      const mark = resuming ? resume[depth] : undefined;
      if (
        mark !== undefined &&
        (entry.name < mark || (entry.name === mark && depth === resume.length - 1))
      )
        continue;
      if (isDeniedPath(join(root, directory, entry.name))) continue;
      entriesVisited += 1;
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.name.includes("\\")) {
        diagnostics.push({ path, reason: "denied:ambiguous-name" });
        continue;
      }
      if (
        exclusions.some((item) =>
          item.includes("/")
            ? path === item || path.startsWith(`${item}/`)
            : path.split("/").includes(item),
        )
      )
        continue;
      if (
        visible &&
        !entry.isSymbolicLink() &&
        !(entry.isDirectory() ? visible.folders : visible.files).has(path)
      )
        continue;
      if (!entry.isDirectory()) {
        if (
          filesTried >= input.maxFiles ||
          bytesRead >= input.maxBytes ||
          matches.length >= limit
        ) {
          truncated = true;
          break;
        }
        filesTried += 1;
      }
      if (entry.isSymbolicLink()) {
        done = path;
        diagnostics.push({ path, reason: "denied:symlink" });
      } else if (entry.isDirectory()) {
        try {
          if (depth + 1 === scope.length) reachedScope = true;
          await visit(path, depth + 1, entry.name === mark);
        } catch (error) {
          signal?.throwIfAborted();
          diagnostics.push({
            path,
            reason: `denied:${error instanceof Error ? error.message : String(error)}`,
          });
        }
        if (truncated) break;
      } else if (entry.isFile()) {
        const length = input.maxBytes - bytesRead;
        const found = matches.length;
        let result: ManagedFileToolResult;
        try {
          result = await search({
            callId: `${input.callId}:file:${entriesVisited}`,
            path,
            query: input.query,
            range: { offset: 0, length },
            maxResults: Math.min(MAX_FILE_SEARCH_RESULTS, limit - matches.length),
            ...(mode ? { mode } : {}),
          });
        } catch (error) {
          signal?.throwIfAborted();
          diagnostics.push({
            path,
            reason: `denied:${error instanceof Error ? error.message : String(error)}`,
          });
          truncated = true;
          // Continuing goes past a file that cannot be searched, or it would stop there again.
          done = path;
          break;
        }
        if (result.status === "completed" && result.operation === "search") {
          filesScanned += 1;
          bytesRead += result.bytesRead;
          if (result.diagnostic) diagnostics.push({ path, reason: result.diagnostic });
          else if (result.lines) for (const line of result.lines) matches.push({ path, ...line });
          else for (const offset of result.matches) matches.push({ path, offset });
          if (result.truncated || result.bytesRead === length) truncated = true;
          if (!result.truncated && !result.diagnostic && result.bytesRead === length) {
            // Cut by what was left of the byte budget: the next call takes this file whole.
            if (length < input.maxBytes) {
              matches.length = found;
              break;
            }
            diagnostics.push({ path, reason: "partly-searched:byte-limit" });
          }
          done = path;
        } else {
          // A refused secret file is passed over like a denied one, or the search would end there.
          const refused =
            result.status === "denied" ||
            (result.status === "rejected" && result.forbidden === true)
              ? result.reason
              : undefined;
          diagnostics.push({
            path,
            reason: refused === undefined ? result.status : `denied:${refused}`,
          });
          if (refused === undefined) truncated = true;
          else done = path;
        }
        if (truncated) break;
      } else {
        done = path;
        diagnostics.push({ path, reason: "denied:unsupported-file" });
      }
    }
  }
  await visit("", 0, resume.length > 0);
  if (!reachedScope && !truncated)
    diagnostics.push({ path: scope.join("/"), reason: "not-searched:no-such-folder-or-excluded" });
  const page = matches.slice(skip, limit);
  const pageFull = page.length === input.maxResults;
  return {
    status: "completed",
    operation: "workspace-search",
    exclusions,
    entriesVisited,
    filesScanned,
    bytesRead,
    matches: page,
    diagnostics,
    truncated,
    ...(truncated && pageFull ? { nextOffset: limit } : {}),
    ...(truncated && !pageFull && done !== undefined ? { resumeAfter: done } : {}),
  };
}

export const WORKSPACE_SEARCH_DEFINITION = {
  type: "function",
  name: "workspace_search",
  description:
    "Search UTF-8 text across authorized workspace files, in name order. The query is literal unless regex is true (JavaScript regular expression syntax). Optional: caseInsensitive, contextBefore/contextAfter lines around each matching line (matches then carry line, text and context), gitignore (default on: skip files git ignores), path (a relative folder to search instead of the whole workspace). A cut result gives nextOffset when the page is full (repeat the call with it as offset), or resumeAfter when the file or byte limit was reached (repeat the call with it as resumeAfter and no offset). Excludes are relative paths (bare names exclude at any depth), combined with trusted configured exclusions and disclosed defaults. Reports denied paths, binary/encoding diagnostics and truncation. maxFiles bounds files searched (folders and skipped files do not count); maxBytes bounds all scanned bytes, of which a binary file takes at most 8 KiB. Never follows symlinks. Very long lines are shortened.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1, maxLength: 4096 },
      excludes: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 1024 },
        maxItems: 100,
      },
      maxFiles: { type: "integer", minimum: 1, maximum: 1000 },
      maxBytes: { type: "integer", minimum: 1, maximum: 8388608 },
      maxResults: { type: "integer", minimum: 1, maximum: 1000 },
      regex: { type: ["boolean", "null"] },
      caseInsensitive: { type: ["boolean", "null"] },
      contextBefore: { type: ["integer", "null"], minimum: 0, maximum: MAX_CONTEXT_LINES },
      contextAfter: { type: ["integer", "null"], minimum: 0, maximum: MAX_CONTEXT_LINES },
      gitignore: { type: ["boolean", "null"] },
      offset: { type: ["integer", "null"], minimum: 0, maximum: MAX_SKIP },
      path: { type: ["string", "null"], maxLength: 1024 },
      resumeAfter: { type: ["string", "null"], maxLength: 1024 },
    },
    required: [
      "query",
      "excludes",
      "maxFiles",
      "maxBytes",
      "maxResults",
      "regex",
      "caseInsensitive",
      "contextBefore",
      "contextAfter",
      "gitignore",
      "offset",
      "path",
      "resumeAfter",
    ],
    additionalProperties: false,
  },
  strict: true,
};
