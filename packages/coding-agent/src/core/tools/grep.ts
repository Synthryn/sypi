import { readFile as fsReadFile, stat as fsStat } from "node:fs/promises";
import type { AgentTool } from "@synthryn/sypi-agent-core";
import { Text } from "@synthryn/sypi-tui";
import { spawn } from "node:child_process";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { type Static, Type } from "typebox";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { ensureTool } from "../../utils/tools-manager.ts";
import type { ToolDefinition, ToolRenderer, ToolRenderResultOptions } from "../extensions/types.ts";
import { toolCardExpandHint } from "../tui/tool-card.ts";
import { resolveToCwd } from "./path-utils.ts";
import { getTextOutput, invalidArgText, shortenPath, str } from "./render-utils.ts";
import { fallbackGrep } from "./search-fallback.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";
import {
  DEFAULT_MAX_BYTES,
  formatSize,
  GREP_MAX_LINE_LENGTH,
  type TruncationResult,
  truncateHead,
  truncateLine,
} from "./truncate.ts";

const grepSchema = Type.Object({
  pattern: Type.String({ description: "Search pattern (regex or literal string)" }),
  path: Type.Optional(
    Type.String({ description: "Directory or file to search (default: current directory)" }),
  ),
  glob: Type.Optional(
    Type.String({ description: "Filter files by glob pattern, e.g. '*.ts' or '**/*.spec.ts'" }),
  ),
  ignoreCase: Type.Optional(
    Type.Boolean({ description: "Case-insensitive search (default: false)" }),
  ),
  literal: Type.Optional(
    Type.Boolean({
      description: "Treat pattern as literal string instead of regex (default: false)",
    }),
  ),
  context: Type.Optional(
    Type.Number({
      description: "Number of lines to show before and after each match (default: 0)",
    }),
  ),
  limit: Type.Optional(
    Type.Number({ description: "Maximum number of matches to return (default: 100)" }),
  ),
});

export type GrepToolInput = Static<typeof grepSchema>;
const DEFAULT_LIMIT = 100;
const SEARCH_RAW_OUTPUT_MAX_BYTES = DEFAULT_MAX_BYTES * 4;
const SEARCH_STDERR_MAX_BYTES = 8 * 1024;

export interface GrepToolDetails {
  truncation?: TruncationResult;
  matchLimitReached?: number;
  linesTruncated?: boolean;
}

/** One line of `rg --json` output. */
interface RgMatch {
  filePath: string;
  lineNumber: number;
  lineText?: string;
}

function searchEnvironment(): NodeJS.ProcessEnv {
  const {
    RIPGREP_CONFIG_PATH: _ripgrepConfigPath,
    FD_OPTIONS: _fdOptions,
    FDFIND_CONFIG_FILE: _fdFindConfigFile,
    ...environment
  } = process.env;
  return environment;
}

function parseRgRecord(line: string): RgMatch | undefined {
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`ripgrep produced malformed JSON output: ${reason}`, { cause: error });
  }
  if (typeof record !== "object" || record === null) {
    throw new Error("ripgrep produced a malformed JSON record");
  }
  const type = (record as { type?: unknown }).type;
  if (type !== "match") return undefined;
  const data = (record as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) {
    throw new Error("ripgrep match record has no data");
  }
  const pathValue = (data as { path?: unknown }).path;
  const lineNumber = (data as { line_number?: unknown }).line_number;
  const lines = (data as { lines?: unknown }).lines;
  if (typeof pathValue !== "object" || pathValue === null || typeof lineNumber !== "number") {
    throw new Error("ripgrep match record is missing a path or line number");
  }
  const filePath = (pathValue as { text?: unknown }).text;
  if (typeof filePath !== "string") {
    throw new Error("ripgrep match record has a non-text path");
  }
  if (typeof lines !== "object" || lines === null) {
    throw new Error("ripgrep match record has no line text");
  }
  const lineText = (lines as { text?: unknown }).text;
  if (lineText !== undefined && typeof lineText !== "string") {
    throw new Error("ripgrep match record has invalid line text");
  }
  return { filePath, lineNumber, ...(lineText === undefined ? {} : { lineText }) };
}

function appendDiagnostic(current: string, chunk: Buffer): string {
  if (Buffer.byteLength(current, "utf-8") >= SEARCH_STDERR_MAX_BYTES) return current;
  const remaining = SEARCH_STDERR_MAX_BYTES - Buffer.byteLength(current, "utf-8");
  return `${current}${chunk.subarray(0, remaining).toString("utf-8")}`;
}

/**
 * Pluggable operations for the grep tool.
 * Override these to delegate search to remote systems (for example SSH).
 */
export interface GrepOperations {
  /** Check if path is a directory. Throws if path does not exist. */
  isDirectory: (absolutePath: string) => Promise<boolean> | boolean;
  /** Read file contents for context lines */
  readFile: (absolutePath: string) => Promise<string> | string;
}

const defaultGrepOperations: GrepOperations = {
  isDirectory: async (p) => (await fsStat(p)).isDirectory(),
  readFile: (p) => fsReadFile(p, "utf-8"),
};

export interface GrepToolOptions {
  /** Custom operations for grep. Default: local filesystem plus ripgrep */
  operations?: GrepOperations;
}

function formatGrepCall(
  args: { pattern: string; path?: string; glob?: string; limit?: number } | undefined,
  theme: Theme,
): string {
  const pattern = str(args?.pattern);
  const rawPath = str(args?.path);
  const displayPath = rawPath !== null ? shortenPath(rawPath || ".") : null;
  const glob = str(args?.glob);
  const limit = args?.limit;
  const invalidArg = invalidArgText(theme);
  let text =
    theme.fg("toolTitle", theme.bold("grep")) +
    " " +
    (pattern === null ? invalidArg : theme.fg("accent", `/${pattern || ""}/`)) +
    theme.fg("toolOutput", ` in ${displayPath === null ? invalidArg : displayPath}`);
  if (glob) text += theme.fg("toolOutput", ` (${glob})`);
  if (limit !== undefined) text += theme.fg("toolOutput", ` limit ${limit}`);
  return text;
}

function formatGrepResult(
  result: {
    content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    details?: GrepToolDetails | undefined;
  },
  options: ToolRenderResultOptions,
  theme: Theme,
  showImages: boolean,
): string {
  const output = getTextOutput(result, showImages).trim();
  let text = "";
  if (output) {
    const lines = output.split("\n");
    const maxLines = options.expanded ? lines.length : 15;
    const displayLines = lines.slice(0, maxLines);
    const remaining = lines.length - maxLines;
    text += `\n${displayLines.map((line) => theme.fg("toolOutput", line)).join("\n")}`;
    if (remaining > 0) {
      text += `${theme.fg("muted", `\n... (${remaining} more lines,`)} ${theme.fg("dim", toolCardExpandHint())}${theme.fg("muted", ")")}`;
    }
  }

  const matchLimit = result.details?.matchLimitReached;
  const truncation = result.details?.truncation;
  const linesTruncated = result.details?.linesTruncated;
  if (matchLimit || truncation?.truncated || linesTruncated) {
    const warnings: string[] = [];
    if (matchLimit) warnings.push(`${matchLimit} matches limit`);
    if (truncation?.truncated)
      warnings.push(`${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
    if (linesTruncated) warnings.push("some lines truncated");
    text += `\n${theme.fg("warning", `[Truncated: ${warnings.join(", ")}]`)}`;
  }
  return text;
}

/** Reusable grep presentation, independent of filesystem search execution. */
export function createGrepToolRenderer(): ToolRenderer<
  typeof grepSchema,
  GrepToolDetails | undefined
> {
  return {
    renderCall(args, theme, context) {
      const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      text.setText(formatGrepCall(args, theme));
      return text;
    },
    renderResult(result, options, theme, context) {
      const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      text.setText(formatGrepResult(result, options, theme, context.showImages));
      return text;
    },
  };
}

export function createGrepToolDefinition(
  cwd: string,
  options?: GrepToolOptions,
): ToolDefinition<typeof grepSchema, GrepToolDetails | undefined> {
  const customOps = options?.operations;
  return {
    name: "grep",
    label: "grep",
    description: `Search file contents for a pattern. Returns matching lines with file paths and line numbers. Respects .gitignore. Output is truncated to ${DEFAULT_LIMIT} matches or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Long lines are truncated to ${GREP_MAX_LINE_LENGTH} chars.`,
    promptSnippet: "Search file contents for patterns (respects .gitignore)",
    parameters: grepSchema,
    ...createGrepToolRenderer(),
    async execute(
      _toolCallId,
      {
        pattern,
        path: searchDir,
        glob,
        ignoreCase,
        literal,
        context,
        limit,
      }: {
        pattern: string;
        path?: string;
        glob?: string;
        ignoreCase?: boolean;
        literal?: boolean;
        context?: number;
        limit?: number;
      },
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
        const settle = (fn: () => void) => {
          if (!settled) {
            settled = true;
            fn();
          }
        };

        void (async () => {
          try {
            const searchPath = resolveToCwd(searchDir || ".", cwd);
            const ops = customOps ?? defaultGrepOperations;
            let isDirectory: boolean;
            try {
              isDirectory = await ops.isDirectory(searchPath);
            } catch {
              settle(() => reject(new Error(`Path not found: ${searchPath}`)));
              return;
            }

            const contextValue = context && context > 0 ? context : 0;
            const effectiveLimit = Math.max(1, limit ?? DEFAULT_LIMIT);
            const formatPath = (filePath: string): string => {
              if (isDirectory) {
                const relative = path.relative(searchPath, filePath);
                if (relative && !relative.startsWith("..")) {
                  return relative.replace(/\\/g, "/");
                }
              }
              return path.basename(filePath);
            };

            const fileCache = new Map<string, string[]>();
            const getFileLines = async (filePath: string): Promise<string[]> => {
              let lines = fileCache.get(filePath);
              if (!lines) {
                try {
                  const content = await ops.readFile(filePath);
                  lines = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
                } catch {
                  lines = [];
                }
                fileCache.set(filePath, lines);
              }
              return lines;
            };

            let matchLimitReached = false;
            let linesTruncated = false;
            const outputLines: string[] = [];
            // Collected during streaming, formatted once the search finishes.
            const matches: Array<{ filePath: string; lineNumber: number; lineText?: string }> = [];

            const formatBlock = async (filePath: string, lineNumber: number): Promise<string[]> => {
              const relativePath = formatPath(filePath);
              const lines = await getFileLines(filePath);
              if (!lines.length) return [`${relativePath}:${lineNumber}: (unable to read file)`];
              const block: string[] = [];
              const start = contextValue > 0 ? Math.max(1, lineNumber - contextValue) : lineNumber;
              const end =
                contextValue > 0 ? Math.min(lines.length, lineNumber + contextValue) : lineNumber;
              for (let current = start; current <= end; current++) {
                const lineText = lines[current - 1] ?? "";
                const sanitized = lineText.replace(/\r/g, "");
                const isMatchLine = current === lineNumber;
                // Truncate long lines so grep output stays compact.
                const { text: truncatedText, wasTruncated } = truncateLine(sanitized);
                if (wasTruncated) linesTruncated = true;
                if (isMatchLine) block.push(`${relativePath}:${current}: ${truncatedText}`);
                else block.push(`${relativePath}-${current}- ${truncatedText}`);
              }
              return block;
            };

            /** Render the collected matches and settle the promise. Shared by both engines. */
            const emit = async (): Promise<void> => {
              if (matches.length === 0) {
                settle(() =>
                  resolve({
                    content: [{ type: "text", text: "No matches found" }],
                    details: undefined,
                  }),
                );
                return;
              }
              for (const match of matches) {
                if (contextValue === 0 && match.lineText !== undefined) {
                  const relativePath = formatPath(match.filePath);
                  const sanitized = match.lineText
                    .replace(/\r\n/g, "\n")
                    .replace(/\r/g, "")
                    .replace(/\n$/, "");
                  const { text: truncatedText, wasTruncated } = truncateLine(sanitized);
                  if (wasTruncated) linesTruncated = true;
                  outputLines.push(`${relativePath}:${match.lineNumber}: ${truncatedText}`);
                } else {
                  const block = await formatBlock(match.filePath, match.lineNumber);
                  outputLines.push(...block);
                }
              }

              const rawOutput = outputLines.join("\n");
              // Apply byte truncation. There is no line limit here because the match limit already capped rows.
              const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
              let output = truncation.content;
              const details: GrepToolDetails = {};
              // Build actionable notices for truncation and match limits.
              const notices: string[] = [];
              if (matchLimitReached) {
                notices.push(
                  `${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
                );
                details.matchLimitReached = effectiveLimit;
              }
              if (truncation.truncated) {
                notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
                details.truncation = truncation;
              }
              if (linesTruncated) {
                notices.push(
                  `Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`,
                );
                details.linesTruncated = true;
              }
              if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
              settle(() =>
                resolve({
                  content: [{ type: "text", text: output }],
                  details: Object.keys(details).length > 0 ? details : undefined,
                }),
              );
            };

            const rgPath = await ensureTool("rg");
            if (!rgPath) {
              // No binary anywhere: search in-process rather than failing the call.
              const found = await fallbackGrep({
                pattern,
                root: searchPath,
                glob,
                ignoreCase,
                literal,
                limit: effectiveLimit,
                signal,
              });
              if (signal?.aborted) {
                settle(() => reject(new Error("Operation aborted")));
                return;
              }
              matches.push(...found);
              matchLimitReached = found.length >= effectiveLimit;
              await emit();
              return;
            }

            const args: string[] = [
              "--no-config",
              "--json",
              "--line-number",
              "--color=never",
              "--hidden",
            ];
            if (ignoreCase) args.push("--ignore-case");
            if (literal) args.push("--fixed-strings");
            if (glob) args.push("--glob", glob);
            args.push("--", pattern, searchPath);

            const child = spawn(rgPath, args, {
              env: searchEnvironment(),
              shell: false,
              stdio: ["ignore", "pipe", "pipe"],
            });
            let stderr = "";
            let matchCount = 0;
            let aborted = false;
            let killedDueToLimit = false;
            let rawBytes = 0;
            let outputOverflow = false;
            let parseError: Error | undefined;
            const decoder = new StringDecoder("utf8");
            let pending = "";

            const cleanup = () => {
              signal?.removeEventListener("abort", onAbort);
            };
            const stopChild = (dueToLimit = false) => {
              if (!child.killed) {
                killedDueToLimit = dueToLimit;
                child.kill();
              }
            };
            const onAbort = () => {
              aborted = true;
              stopChild();
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            child.stderr?.on("data", (chunk) => {
              stderr = appendDiagnostic(stderr, chunk as Buffer);
            });

            child.stdout?.on("data", (chunk: Buffer) => {
              rawBytes += chunk.length;
              if (rawBytes > SEARCH_RAW_OUTPUT_MAX_BYTES) {
                outputOverflow = true;
                stopChild();
                return;
              }
              pending += decoder.write(chunk);
              let newline = pending.indexOf("\n");
              while (newline !== -1) {
                const line = pending.slice(0, newline);
                pending = pending.slice(newline + 1);
                if (line.length > 0 && parseError === undefined && matchCount < effectiveLimit) {
                  try {
                    const match = parseRgRecord(line);
                    if (match !== undefined) {
                      matchCount++;
                      matches.push(match);
                      if (matchCount >= effectiveLimit) {
                        matchLimitReached = true;
                        stopChild(true);
                      }
                    }
                  } catch (error: unknown) {
                    parseError = error instanceof Error ? error : new Error(String(error));
                    stopChild();
                  }
                }
                newline = pending.indexOf("\n");
              }
            });

            child.on("error", (error) => {
              cleanup();
              settle(() => reject(new Error(`Failed to run ripgrep: ${error.message}`)));
            });
            child.on("close", (code) => {
              void handleClose(code);
            });
            async function handleClose(code: number | null): Promise<void> {
              cleanup();
              if (aborted) {
                settle(() => reject(new Error("Operation aborted")));
                return;
              }
              if (outputOverflow) {
                settle(() =>
                  reject(
                    new Error(
                      `ripgrep output exceeded the ${formatSize(SEARCH_RAW_OUTPUT_MAX_BYTES)} search cap; narrow pattern, path, or glob and retry`,
                    ),
                  ),
                );
                return;
              }
              pending += decoder.end();
              if (pending.trim().length > 0 && parseError === undefined) {
                try {
                  parseRgRecord(pending);
                } catch (error: unknown) {
                  parseError = error instanceof Error ? error : new Error(String(error));
                }
              }
              if (parseError !== undefined) {
                settle(() => reject(parseError));
                return;
              }
              if (!killedDueToLimit && code !== 0 && code !== 1) {
                const errorMsg = stderr.trim() || `ripgrep exited with code ${code}`;
                settle(() => reject(new Error(errorMsg)));
                return;
              }
              await emit();
            }
          } catch (err) {
            settle(() => reject(err as Error));
          }
        })();
      });
    },
  };
}

export function createGrepTool(
  cwd: string,
  options?: GrepToolOptions,
): AgentTool<typeof grepSchema> {
  return wrapToolDefinition(createGrepToolDefinition(cwd, options));
}
