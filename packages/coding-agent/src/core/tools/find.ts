import type { AgentTool } from "@synthryn/sypi-agent-core";
import { Text } from "@synthryn/sypi-tui";
import { spawn } from "node:child_process";
import path from "node:path";
import { type Static, Type } from "typebox";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { ensureTool } from "../../utils/tools-manager.ts";
import type { ToolDefinition, ToolRenderer, ToolRenderResultOptions } from "../extensions/types.ts";
import { toolCardExpandHint } from "../tui/tool-card.ts";
import { pathExists, resolveToCwd } from "./path-utils.ts";
import { getTextOutput, invalidArgText, shortenPath, str } from "./render-utils.ts";
import { fallbackGlob } from "./search-fallback.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { DEFAULT_MAX_BYTES, formatSize, type TruncationResult, truncateHead } from "./truncate.ts";

function toPosixPath(value: string): string {
  return value.split(path.sep).join("/");
}

interface FindResult {
  content: Array<{ type: "text"; text: string }>;
  details: FindToolDetails | undefined;
}

/** Apply the result-limit and byte-limit notices shared by every code path. */
function summarizeMatches(relativized: string[], effectiveLimit: number): FindResult {
  if (relativized.length === 0) {
    return {
      content: [{ type: "text", text: "No files found matching pattern" }],
      details: undefined,
    };
  }
  const truncation = truncateHead(relativized.join("\n"), { maxLines: Number.MAX_SAFE_INTEGER });
  let resultOutput = truncation.content;
  const details: FindToolDetails = {};
  const notices: string[] = [];
  if (relativized.length >= effectiveLimit) {
    notices.push(
      `${effectiveLimit} results limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
    );
    details.resultLimitReached = effectiveLimit;
  }
  if (truncation.truncated) {
    notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
    details.truncation = truncation;
  }
  if (notices.length > 0) resultOutput += `\n\n[${notices.join(". ")}]`;
  return {
    content: [{ type: "text", text: resultOutput }],
    details: Object.keys(details).length > 0 ? details : undefined,
  };
}

const findSchema = Type.Object({
  pattern: Type.String({
    description: "Glob pattern to match files, e.g. '*.ts', '**/*.json', or 'src/**/*.spec.ts'",
  }),
  path: Type.Optional(
    Type.String({ description: "Directory to search in (default: current directory)" }),
  ),
  limit: Type.Optional(Type.Number({ description: "Maximum number of results (default: 1000)" })),
});

export type FindToolInput = Static<typeof findSchema>;

const DEFAULT_LIMIT = 1000;
const SEARCH_RAW_OUTPUT_MAX_BYTES = DEFAULT_MAX_BYTES * 4;
const SEARCH_STDERR_MAX_BYTES = 8 * 1024;

function searchEnvironment(): NodeJS.ProcessEnv {
  const {
    RIPGREP_CONFIG_PATH: _ripgrepConfigPath,
    FD_OPTIONS: _fdOptions,
    FDFIND_CONFIG_FILE: _fdFindConfigFile,
    ...environment
  } = process.env;
  return environment;
}

function appendDiagnostic(current: string, chunk: Buffer): string {
  if (Buffer.byteLength(current, "utf-8") >= SEARCH_STDERR_MAX_BYTES) return current;
  const remaining = SEARCH_STDERR_MAX_BYTES - Buffer.byteLength(current, "utf-8");
  return `${current}${chunk.subarray(0, remaining).toString("utf-8")}`;
}

export interface FindToolDetails {
  truncation?: TruncationResult;
  resultLimitReached?: number;
}

/**
 * Pluggable operations for the find tool.
 * Override these to delegate file search to remote systems (for example SSH).
 */
export interface FindOperations {
  /** Check if path exists */
  exists: (absolutePath: string) => Promise<boolean> | boolean;
  /** Find files matching glob pattern. Returns relative or absolute paths. */
  glob: (
    pattern: string,
    cwd: string,
    options: { ignore: string[]; limit: number },
  ) => Promise<string[]> | string[];
}

export interface FindToolOptions {
  /** Custom operations for find. Default: local filesystem plus fd */
  operations?: FindOperations;
}

function formatFindCall(
  args: { pattern: string; path?: string; limit?: number } | undefined,
  theme: Theme,
): string {
  const pattern = str(args?.pattern);
  const rawPath = str(args?.path);
  const displayPath = rawPath !== null ? shortenPath(rawPath || ".") : null;
  const limit = args?.limit;
  const invalidArg = invalidArgText(theme);
  let text =
    theme.fg("toolTitle", theme.bold("find")) +
    " " +
    (pattern === null ? invalidArg : theme.fg("accent", pattern || "")) +
    theme.fg("toolOutput", ` in ${displayPath === null ? invalidArg : displayPath}`);
  if (limit !== undefined) {
    text += theme.fg("toolOutput", ` (limit ${limit})`);
  }
  return text;
}

function formatFindResult(
  result: {
    content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    details?: FindToolDetails | undefined;
  },
  options: ToolRenderResultOptions,
  theme: Theme,
  showImages: boolean,
): string {
  const output = getTextOutput(result, showImages).trim();
  let text = "";
  if (output) {
    const lines = output.split("\n");
    const maxLines = options.expanded ? lines.length : 20;
    const displayLines = lines.slice(0, maxLines);
    const remaining = lines.length - maxLines;
    text += `\n${displayLines.map((line) => theme.fg("toolOutput", line)).join("\n")}`;
    if (remaining > 0) {
      text += `${theme.fg("muted", `\n... (${remaining} more lines,`)} ${theme.fg("dim", toolCardExpandHint())}${theme.fg("muted", ")")}`;
    }
  }

  const resultLimit = result.details?.resultLimitReached;
  const truncation = result.details?.truncation;
  if (resultLimit || truncation?.truncated) {
    const warnings: string[] = [];
    if (resultLimit) warnings.push(`${resultLimit} results limit`);
    if (truncation?.truncated)
      warnings.push(`${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
    text += `\n${theme.fg("warning", `[Truncated: ${warnings.join(", ")}]`)}`;
  }
  return text;
}

/** Reusable find presentation, independent of filesystem search execution. */
export function createFindToolRenderer(): ToolRenderer<
  typeof findSchema,
  FindToolDetails | undefined
> {
  return {
    renderCall(args, theme, context) {
      const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      text.setText(formatFindCall(args, theme));
      return text;
    },
    renderResult(result, options, theme, context) {
      const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      text.setText(formatFindResult(result, options, theme, context.showImages));
      return text;
    },
  };
}

export function createFindToolDefinition(
  cwd: string,
  options?: FindToolOptions,
): ToolDefinition<typeof findSchema, FindToolDetails | undefined> {
  const customOps = options?.operations;
  return {
    name: "find",
    label: "find",
    description: `Search for files by glob pattern. Returns matching file paths relative to the search directory. Respects .gitignore. Output is truncated to ${DEFAULT_LIMIT} results or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first).`,
    promptSnippet: "Find files by glob pattern (respects .gitignore)",
    parameters: findSchema,
    ...createFindToolRenderer(),
    async execute(
      _toolCallId,
      { pattern, path: searchDir, limit }: { pattern: string; path?: string; limit?: number },
      signal?: AbortSignal,
      _onUpdate?,
      _ctx?,
    ) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("Operation aborted"));
          return;
        }

        let settled = false;
        let stopChild: (() => void) | undefined;
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          stopChild = undefined;
          fn();
        };
        const onAbort = () => {
          stopChild?.();
          settle(() => reject(new Error("Operation aborted")));
        };
        signal?.addEventListener("abort", onAbort, { once: true });

        void (async () => {
          try {
            const searchPath = resolveToCwd(searchDir || ".", cwd);
            const effectiveLimit = limit ?? DEFAULT_LIMIT;

            // If custom operations provide glob(), use that instead of fd.
            if (customOps?.glob) {
              if (!(await customOps.exists(searchPath))) {
                settle(() => reject(new Error(`Path not found: ${searchPath}`)));
                return;
              }
              if (signal?.aborted) {
                settle(() => reject(new Error("Operation aborted")));
                return;
              }
              const results = await customOps.glob(pattern, searchPath, {
                ignore: ["**/node_modules/**", "**/.git/**"],
                limit: effectiveLimit,
              });
              if (signal?.aborted) {
                settle(() => reject(new Error("Operation aborted")));
                return;
              }

              // Relativize paths against the search root for stable output.
              const relativized = results.map((p) => {
                if (p.startsWith(searchPath)) return toPosixPath(p.slice(searchPath.length + 1));
                return toPosixPath(path.relative(searchPath, p));
              });
              settle(() => resolve(summarizeMatches(relativized, effectiveLimit)));
              return;
            }

            // Default implementation uses fd, or the JS walk when it is absent.
            const fdPath = await ensureTool("fd");
            if (signal?.aborted) {
              settle(() => reject(new Error("Operation aborted")));
              return;
            }
            if (!fdPath) {
              if (!(await pathExists(searchPath))) {
                settle(() => reject(new Error(`Path not found: ${searchPath}`)));
                return;
              }
              const found = await fallbackGlob(pattern, searchPath, effectiveLimit, signal);
              if (signal?.aborted) {
                settle(() => reject(new Error("Operation aborted")));
                return;
              }
              const relative = found.map((p) => toPosixPath(path.relative(searchPath, p)));
              settle(() => resolve(summarizeMatches(relative, effectiveLimit)));
              return;
            }

            const args: string[] = ["--glob", "--color=never", "--hidden", "--print0"];

            // fd normally ignores .gitignore outside git repos, so keep --no-require-git
            // there. Inside repos, use fd's default git-aware behavior so parent
            // .gitignore rules stop at nested repo boundaries.
            let insideGitRepo = false;
            for (let current = searchPath; ;) {
              if (await pathExists(path.join(current, ".git"))) {
                insideGitRepo = true;
                break;
              }
              const parent = path.dirname(current);
              if (parent === current) break;
              current = parent;
            }
            if (!insideGitRepo) args.push("--no-require-git");
            args.push("--max-results", String(effectiveLimit));

            // fd --glob matches against the basename unless --full-path is set; in --full-path
            // mode it matches against the absolute candidate path, so a path-containing
            // pattern like 'src/**/*.spec.ts' needs a leading '**/' to match anything.
            let effectivePattern = pattern;
            if (pattern.includes("/")) {
              args.push("--full-path");
              if (!pattern.startsWith("/") && !pattern.startsWith("**/") && pattern !== "**") {
                effectivePattern = `**/${pattern}`;
              }
            }
            args.push("--", effectivePattern, searchPath);

            const child = spawn(fdPath, args, {
              env: searchEnvironment(),
              shell: false,
              stdio: ["ignore", "pipe", "pipe"],
            });
            let stderr = "";
            const chunks: Buffer[] = [];
            let rawBytes = 0;
            let outputOverflow = false;

            stopChild = () => {
              if (!child.killed) {
                child.kill();
              }
            };

            const cleanup = () => {
              signal?.removeEventListener("abort", onAbort);
            };

            child.stderr?.on("data", (chunk) => {
              stderr = appendDiagnostic(stderr, chunk as Buffer);
            });

            child.stdout?.on("data", (chunk: Buffer) => {
              rawBytes += chunk.length;
              if (rawBytes > SEARCH_RAW_OUTPUT_MAX_BYTES) {
                outputOverflow = true;
                stopChild?.();
                return;
              }
              chunks.push(chunk);
            });

            child.on("error", (error) => {
              cleanup();
              settle(() => reject(new Error(`Failed to run fd: ${error.message}`)));
            });

            child.on("close", (code) => {
              cleanup();
              if (signal?.aborted) {
                settle(() => reject(new Error("Operation aborted")));
                return;
              }
              if (outputOverflow) {
                settle(() =>
                  reject(
                    new Error(
                      `fd output exceeded the ${formatSize(SEARCH_RAW_OUTPUT_MAX_BYTES)} search cap; narrow pattern or path and retry`,
                    ),
                  ),
                );
                return;
              }
              const output = Buffer.concat(chunks);
              if (code !== 0) {
                const errorMsg = stderr.trim() || `fd exited with code ${code}`;
                if (output.length === 0) {
                  settle(() => reject(new Error(errorMsg)));
                  return;
                }
              }
              if (output.length === 0) {
                settle(() =>
                  resolve({
                    content: [{ type: "text", text: "No files found matching pattern" }],
                    details: undefined,
                  }),
                );
                return;
              }

              const records = output.toString("utf-8").split("\0");
              const trailing = records.pop();
              if (trailing !== "") {
                settle(() => reject(new Error("fd produced malformed NUL-delimited output")));
                return;
              }

              const relativized: string[] = [];
              for (const line of records) {
                if (line.length === 0) {
                  settle(() => reject(new Error("fd produced an empty path record")));
                  return;
                }
                const hadTrailingSlash = line.endsWith("/") || line.endsWith("\\");
                let relativePath = line;
                if (line.startsWith(searchPath)) {
                  relativePath = line.slice(searchPath.length + 1);
                } else {
                  relativePath = path.relative(searchPath, line);
                }
                if (hadTrailingSlash && !relativePath.endsWith("/")) relativePath += "/";
                relativized.push(toPosixPath(relativePath));
              }

              settle(() => resolve(summarizeMatches(relativized, effectiveLimit)));
            });
          } catch (e) {
            if (signal?.aborted) {
              settle(() => reject(new Error("Operation aborted")));
              return;
            }
            const error = e instanceof Error ? e : new Error(String(e));
            settle(() => reject(error));
          }
        })();
      });
    },
  };
}

export function createFindTool(
  cwd: string,
  options?: FindToolOptions,
): AgentTool<typeof findSchema> {
  return wrapToolDefinition(createFindToolDefinition(cwd, options));
}
