import { opendir } from "node:fs/promises";
import { join } from "node:path";
import { validateFileSearchQuery, validateFileSearchResultLimit } from "./file-search.ts";
import type { ManagedFileToolResult } from "./managed-files/types.ts";

export type WorkspaceSearchInput = {
  readonly callId: string;
  readonly query: string;
  readonly excludes: readonly string[];
  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly maxResults: number;
};

let defaultSearchExcludes: readonly string[] = [".git", ".hg", ".svn", "node_modules"];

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
  defaultSearchExcludes = searchExclusions(value);
}

export function validateWorkspaceSearch(
  candidate: unknown,
): asserts candidate is WorkspaceSearchInput {
  // The checks below are the validation; the type only names the fields they read.
  const input = candidate as WorkspaceSearchInput;
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).toSorted().join(",") !==
      "callId,excludes,maxBytes,maxFiles,maxResults,query" ||
    typeof input.callId !== "string" ||
    !input.callId.trim()
  )
    throw new TypeError("invalid workspace search arguments");
  validateFileSearchQuery(input.query);
  searchExclusions(input.excludes);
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
  readonly matches: readonly { readonly path: string; readonly offset: number }[];
  readonly diagnostics: readonly { readonly path: string; readonly reason: string }[];
  readonly truncated: boolean;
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
  }) => Promise<ManagedFileToolResult>,
  checkDirectory: (path: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<WorkspaceSearchResult> {
  validateWorkspaceSearch(input);
  const exclusions = [
    ...new Set([...defaultSearchExcludes, ...configuredExcludes, ...input.excludes]),
  ];
  const matches: { path: string; offset: number }[] = [];
  const diagnostics: { path: string; reason: string }[] = [];
  let entriesVisited = 0;
  let filesScanned = 0;
  let bytesRead = 0;
  let truncated = false;
  async function visit(directory: string): Promise<void> {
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
    for await (const entry of handle) {
      signal?.throwIfAborted();
      await checkDirectory(directory);
      signal?.throwIfAborted();
      if (
        entriesVisited >= input.maxFiles ||
        bytesRead >= input.maxBytes ||
        matches.length >= input.maxResults
      ) {
        truncated = true;
        break;
      }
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
      if (entry.isSymbolicLink()) {
        diagnostics.push({ path, reason: "denied:symlink" });
      } else if (entry.isDirectory()) {
        try {
          await visit(path);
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
        let result: ManagedFileToolResult;
        try {
          result = await search({
            callId: `${input.callId}:file:${entriesVisited}`,
            path,
            query: input.query,
            range: { offset: 0, length },
            maxResults: input.maxResults - matches.length,
          });
        } catch (error) {
          signal?.throwIfAborted();
          diagnostics.push({
            path,
            reason: `denied:${error instanceof Error ? error.message : String(error)}`,
          });
          truncated = true;
          break;
        }
        if (result.status === "completed" && result.operation === "search") {
          filesScanned += 1;
          bytesRead += result.bytesRead;
          if (result.diagnostic) diagnostics.push({ path, reason: result.diagnostic });
          else for (const offset of result.matches) matches.push({ path, offset });
          if (result.truncated || result.bytesRead === length) truncated = true;
        } else {
          diagnostics.push({
            path,
            reason: result.status === "denied" ? `denied:${result.reason}` : result.status,
          });
          if (result.status !== "denied") {
            truncated = true;
          }
        }
        if (truncated) break;
      } else diagnostics.push({ path, reason: "denied:unsupported-file" });
    }
  }
  await visit("");
  return {
    status: "completed",
    operation: "workspace-search",
    exclusions,
    entriesVisited,
    filesScanned,
    bytesRead,
    matches,
    diagnostics,
    truncated,
  };
}

export const WORKSPACE_SEARCH_DEFINITION = {
  type: "function",
  name: "workspace_search",
  description:
    "Search literal UTF-8 text across authorized workspace files. Excludes are relative paths (bare names exclude at any depth), combined with trusted configured exclusions and disclosed defaults. Reports denied paths, binary/encoding diagnostics and truncation. maxFiles also bounds directory entries visited; maxBytes bounds all scanned bytes. Never follows symlinks.",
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
    },
    required: ["query", "excludes", "maxFiles", "maxBytes", "maxResults"],
    additionalProperties: false,
  },
  strict: true,
};
