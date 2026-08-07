import {
  basename,
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve as resolvePath,
  sep,
} from "node:path";
import type { AgentTool } from "@synthryn/sypi-agent-core";
import type { Api, ImageContent, Model, TextContent } from "@synthryn/sypi-ai";
import { Text } from "@synthryn/sypi-tui";
import { constants } from "node:fs";
import { access as fsAccess, readFile as fsReadFile } from "node:fs/promises";
import { type Static, Type } from "typebox";
import { getReadmePath } from "../../config.ts";
import { keyHint, keyText } from "../../modes/interactive/components/keybinding-hints.ts";
import {
  getLanguageFromPath,
  highlightCode,
  type Theme,
} from "../../modes/interactive/theme/theme.ts";
import { processImage } from "../../utils/image-process.ts";
import { MAX_INPUT_BYTES } from "../../utils/image-resize-core.ts";
import { detectSupportedImageMimeTypeFromFile } from "../../utils/mime.ts";
import { formatPathRelativeToCwdOrAbsolute } from "../../utils/paths.ts";
import type { ToolDefinition, ToolRenderer, ToolRenderResultOptions } from "../extensions/types.ts";
import { resolveReadPathAsync, resolveToCwd } from "./path-utils.ts";
import { getTextOutput, renderToolPath, replaceTabs, str } from "./render-utils.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  type TruncationResult,
  truncateHead,
} from "./truncate.ts";

const readSchema = Type.Object({
  path: Type.String({ description: "Path to the file to read (relative or absolute)" }),
  offset: Type.Optional(
    Type.Number({ description: "Line number to start reading from (1-indexed)" }),
  ),
  limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read" })),
});

export type ReadToolInput = Static<typeof readSchema>;

export interface ReadToolDetails {
  truncation?: TruncationResult;
  structuralSummary?: { readonly totalLines: number };
}

interface CompactReadClassification {
  kind: "docs" | "resource" | "skill";
  label: string;
}

const COMPACT_RESOURCE_FILE_NAMES = new Set(["AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"]);

/**
 * Pluggable operations for the read tool.
 * Override these to delegate file reading to remote systems (for example SSH).
 */
export interface ReadOperations {
  /** Read file contents as a Buffer */
  readFile: (absolutePath: string) => Promise<Buffer>;
  /** Check if file is readable (throw if not) */
  access: (absolutePath: string) => Promise<void>;
  /** Detect image MIME type, return null or undefined for non-images */
  detectImageMimeType?: (absolutePath: string) => Promise<string | null | undefined>;
}

const defaultReadOperations: ReadOperations = {
  readFile: (path) => fsReadFile(path),
  access: (path) => fsAccess(path, constants.R_OK),
  detectImageMimeType: detectSupportedImageMimeTypeFromFile,
};

export interface ReadToolOptions {
  /** Whether to auto-resize images to 2000x2000 max. Default: true */
  autoResizeImages?: boolean;
  /** Custom operations for file reading. Default: local filesystem */
  operations?: ReadOperations;
  /** Optional internal route resolver, checked before filesystem path resolution. */
  virtualResolver?: VirtualReadResolver;
  /** Minimum code-file line count for the default structural summary. */
  structuralSummaryThreshold?: number;
}

export const DEFAULT_STRUCTURAL_SUMMARY_THRESHOLD = 160;
const STRUCTURAL_RECOVERY_LINES = 80;
const STRUCTURAL_SIGNATURE_LIMIT = 16;
const STRUCTURAL_CODE_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".cpp",
  ".cs",
  ".cts",
  ".go",
  ".h",
  ".hpp",
  ".java",
  ".js",
  ".jsx",
  ".kt",
  ".mjs",
  ".mts",
  ".php",
  ".py",
  ".rb",
  ".rs",
  ".swift",
  ".ts",
  ".tsx",
]);

function structuralSignature(line: string, extension: string): string | undefined {
  const trimmed = line.trim();
  const pattern =
    extension === ".py"
      ? /^(?:async\s+def|def|class)\s+[A-Za-z_][\w]*/
      : extension === ".go"
        ? /^(?:func|type|var|const)\s+(?:\([^)]*\)\s*)?[A-Za-z_][\w]*/
        : extension === ".rs"
          ? /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl|mod|const)\s+[A-Za-z_][\w]*/
          : /^(?:export\s+(?:default\s+)?|public\s+|private\s+|protected\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const|let|var|def|struct|trait|impl|module|namespace)\s+[A-Za-z_$][\w$]*/;
  const match = trimmed.match(pattern);
  if (match === null) return undefined;
  return trimmed.replace(/\s+/g, " ").slice(0, 120);
}

function recoveryRanges(path: string, totalLines: number): string[] {
  const ranges: string[] = [];
  for (let start = 1; start <= totalLines; start += STRUCTURAL_RECOVERY_LINES) {
    const end = Math.min(start + STRUCTURAL_RECOVERY_LINES - 1, totalLines);
    ranges.push(path + ":" + start + "-" + end);
  }
  return ranges;
}

function structuralReadSummary(
  path: string,
  lines: readonly string[],
  threshold: number,
): string | undefined {
  if (lines.length < threshold || !STRUCTURAL_CODE_EXTENSIONS.has(extname(path).toLowerCase()))
    return undefined;
  const extension = extname(path).toLowerCase();
  const signatures = lines
    .map((line, index) => {
      const signature = structuralSignature(line, extension);
      return signature === undefined ? undefined : { line: index + 1, signature };
    })
    .filter(
      (entry): entry is { readonly line: number; readonly signature: string } =>
        entry !== undefined,
    );
  if (signatures.length === 0) return undefined;
  const shown = signatures.slice(0, STRUCTURAL_SIGNATURE_LIMIT);
  const omitted = signatures.length - shown.length;
  const selectorPath = toPosixPath(path);
  const ranges = recoveryRanges(selectorPath, lines.length);
  return [
    "[Structural summary: " + selectorPath + " (" + lines.length + " lines)]",
    ...shown.map((entry) => "L" + entry.line + ": " + entry.signature),
    ...(omitted === 0 ? [] : ["... " + omitted + " additional declarations"]),
    "",
    "[elided; re-read needed ranges: " +
      ranges.join(", ") +
      ". Use offset=<start> limit=<line-count>.]",
  ].join("\n");
}

interface VirtualReadRequest {
  readonly path: string;
  readonly offset: number | undefined;
  readonly limit: number | undefined;
}

type VirtualReadResponse =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "schema-correction"; readonly message: string };

type VirtualReadResolver = (
  request: VirtualReadRequest,
) => Promise<VirtualReadResponse | undefined> | VirtualReadResponse | undefined;

function virtualReadText(response: unknown): string | undefined {
  if (typeof response !== "object" || response === null) return undefined;
  const record = response as Record<string, unknown>;
  if (record["kind"] === "text" && typeof record["text"] === "string") return record["text"];
  if (record["kind"] === "schema-correction" && typeof record["message"] === "string") {
    return `[Virtual read request needs correction: ${record["message"]}]`;
  }
  return undefined;
}

type ReadRenderArgs = { path?: string; file_path?: string; offset?: number; limit?: number };

function formatReadLineRange(args: ReadRenderArgs | undefined, theme: Theme): string {
  if (args?.offset === undefined && args?.limit === undefined) return "";
  const startLine = args.offset ?? 1;
  const endLine = args.limit !== undefined ? startLine + args.limit - 1 : "";
  return theme.fg("warning", `:${startLine}${endLine ? `-${endLine}` : ""}`);
}

function formatReadCall(args: ReadRenderArgs | undefined, theme: Theme, cwd: string): string {
  const pathDisplay = renderToolPath(str(args?.file_path ?? args?.path), theme, cwd);
  return `${theme.fg("toolTitle", theme.bold("read"))} ${pathDisplay}${formatReadLineRange(args, theme)}`;
}

function trimTrailingEmptyLines(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && lines[end - 1] === "") {
    end--;
  }
  return lines.slice(0, end);
}

function getNonVisionImageNote(model: Model<Api> | undefined): string | undefined {
  if (!model || model.input.includes("image")) {
    return undefined;
  }
  return "[Current model does not support images. The image will be omitted from this request.]";
}

function toPosixPath(filePath: string): string {
  return filePath.split(sep).join("/");
}

function getPiDocsClassification(absolutePath: string): CompactReadClassification | undefined {
  const packageRoot = dirname(getReadmePath());
  const relativePath = relative(resolvePath(packageRoot), resolvePath(absolutePath));
  if (
    relativePath === "" ||
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    return undefined;
  }

  const label = toPosixPath(relativePath);
  if (label === "README.md" || label.startsWith("docs/") || label.startsWith("examples/")) {
    return { kind: "docs", label };
  }
  return undefined;
}

function getCompactReadClassification(
  args: ReadRenderArgs | undefined,
  cwd: string,
): CompactReadClassification | undefined {
  const rawPath = str(args?.file_path ?? args?.path);
  if (!rawPath) return undefined;

  const absolutePath = resolveToCwd(rawPath, cwd);
  const fileName = basename(absolutePath);
  if (fileName === "SKILL.md") {
    return { kind: "skill", label: basename(dirname(absolutePath)) || fileName };
  }

  const docsClassification = getPiDocsClassification(absolutePath);
  if (docsClassification) return docsClassification;

  if (COMPACT_RESOURCE_FILE_NAMES.has(fileName)) {
    return { kind: "resource", label: formatPathRelativeToCwdOrAbsolute(absolutePath, cwd) };
  }

  return undefined;
}

function formatCompactReadCall(
  classification: CompactReadClassification,
  args: ReadRenderArgs | undefined,
  theme: Theme,
): string {
  const expandHint = theme.fg("dim", ` (${keyText("app.tools.expand")} to expand)`);
  if (classification.kind === "skill") {
    return (
      theme.fg("customMessageLabel", `\x1b[1m[skill]\x1b[22m `) +
      theme.fg("customMessageText", classification.label) +
      formatReadLineRange(args, theme) +
      expandHint
    );
  }

  return (
    theme.fg("toolTitle", theme.bold(`read ${classification.kind}`)) +
    " " +
    theme.fg("accent", classification.label) +
    formatReadLineRange(args, theme) +
    expandHint
  );
}

function readRenderArgs(value: unknown): ReadRenderArgs | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  return {
    ...(typeof record["path"] === "string" ? { path: record["path"] } : {}),
    ...(typeof record["file_path"] === "string" ? { file_path: record["file_path"] } : {}),
    ...(typeof record["offset"] === "number" ? { offset: record["offset"] } : {}),
    ...(typeof record["limit"] === "number" ? { limit: record["limit"] } : {}),
  };
}

function plainReadLineRange(args: ReadRenderArgs | undefined): string {
  if (args?.offset === undefined && args?.limit === undefined) return "";
  const startLine = args.offset ?? 1;
  const endLine = args.limit === undefined ? "" : startLine + args.limit - 1;
  return `:${startLine}${endLine === "" ? "" : `-${endLine}`}`;
}

/** Compact target used by the package-owned built-in card. */
export function describeReadToolCardTarget(value: unknown, cwd: string): string {
  const args = readRenderArgs(value);
  const classification = getCompactReadClassification(args, cwd);
  const range = plainReadLineRange(args);
  if (classification?.kind === "skill") return `[skill] ${classification.label}${range}`;
  if (classification !== undefined) return `${classification.kind} ${classification.label}${range}`;
  const rawPath = str(args?.file_path ?? args?.path);
  if (rawPath === null) return "";
  return formatPathRelativeToCwdOrAbsolute(resolveToCwd(rawPath, cwd), cwd) + range;
}

function formatReadResult(
  args: ReadRenderArgs | undefined,
  result: { content: (TextContent | ImageContent)[]; details?: ReadToolDetails },
  options: ToolRenderResultOptions,
  theme: Theme,
  showImages: boolean,
  _cwd: string,
  isError: boolean,
): string {
  if (!options.expanded && !isError) {
    return "";
  }

  const rawPath = str(args?.file_path ?? args?.path);
  const output = getTextOutput(result, showImages);
  const lang = !isError && rawPath ? getLanguageFromPath(rawPath) : undefined;
  const renderedLines = lang ? highlightCode(replaceTabs(output), lang) : output.split("\n");
  const lines = trimTrailingEmptyLines(renderedLines);
  const maxLines = options.expanded ? lines.length : 10;
  const displayLines = lines.slice(0, maxLines);
  const remaining = lines.length - maxLines;
  let text = `\n${displayLines.map((line) => (lang ? replaceTabs(line) : theme.fg("toolOutput", replaceTabs(line)))).join("\n")}`;
  if (remaining > 0) {
    text += `${theme.fg("muted", `\n... (${remaining} more lines,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
  }

  const truncation = result.details?.truncation;
  if (truncation?.truncated) {
    if (truncation.firstLineExceedsLimit) {
      text += `\n${theme.fg("warning", `[First line exceeds ${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit]`)}`;
    } else if (truncation.truncatedBy === "lines") {
      text += `\n${theme.fg("warning", `[Truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines (${truncation.maxLines ?? DEFAULT_MAX_LINES} line limit)]`)}`;
    } else {
      text += `\n${theme.fg("warning", `[Truncated: ${truncation.outputLines} lines shown (${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit)]`)}`;
    }
  }
  return text;
}

/** Reusable read presentation, independent of filesystem execution. */
export function createReadToolRenderer(): ToolRenderer<
  typeof readSchema,
  ReadToolDetails | undefined
> {
  return {
    renderCall(args, theme, context) {
      const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      const classification = !context.expanded
        ? getCompactReadClassification(args, context.cwd)
        : undefined;
      text.setText(
        classification
          ? formatCompactReadCall(classification, args, theme)
          : formatReadCall(args, theme, context.cwd),
      );
      return text;
    },
    renderResult(result, options, theme, context) {
      const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      const renderedResult =
        result.details === undefined
          ? { content: result.content }
          : { content: result.content, details: result.details };
      text.setText(
        formatReadResult(
          context.args,
          renderedResult,
          options,
          theme,
          context.showImages,
          context.cwd,
          context.isError,
        ),
      );
      return text;
    },
  };
}

export function createReadToolDefinition(
  cwd: string,
  options?: ReadToolOptions,
): ToolDefinition<typeof readSchema, ReadToolDetails | undefined> {
  const autoResizeImages = options?.autoResizeImages ?? true;
  const configuredStructuralSummaryThreshold = options?.structuralSummaryThreshold;
  const structuralSummaryThreshold =
    typeof configuredStructuralSummaryThreshold === "number" &&
    Number.isFinite(configuredStructuralSummaryThreshold) &&
    configuredStructuralSummaryThreshold >= 1
      ? Math.floor(configuredStructuralSummaryThreshold)
      : DEFAULT_STRUCTURAL_SUMMARY_THRESHOLD;
  const ops = options?.operations ?? defaultReadOperations;
  const virtualResolver = options?.virtualResolver;
  return {
    name: "read",
    label: "read",
    description: `Read the contents of a file. Supports text files and images (jpg, png, gif, webp, bmp). Images are sent as attachments. For text files, output is truncated to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Use offset/limit for large files. When you need the full file, continue with offset until complete.`,
    promptSnippet: "Read file contents",
    promptGuidelines: ["Use read to examine files instead of cat or sed."],
    parameters: readSchema,
    ...createReadToolRenderer(),
    async execute(
      _toolCallId,
      { path, offset, limit }: { path: string; offset?: number; limit?: number },
      signal?: AbortSignal,
      _onUpdate?,
      ctx?,
    ) {
      return new Promise<{
        content: (TextContent | ImageContent)[];
        details: ReadToolDetails | undefined;
      }>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("Operation aborted"));
          return;
        }
        let aborted = false;
        const onAbort = () => {
          aborted = true;
          reject(new Error("Operation aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });

        void (async () => {
          try {
            if (virtualResolver !== undefined) {
              const virtual = await virtualResolver({ path, offset, limit });
              if (virtual !== undefined) {
                const text = virtualReadText(virtual);
                resolve({
                  content: [
                    {
                      type: "text",
                      text:
                        text ??
                        '[Virtual read resolver returned an invalid response. Expected { kind: "text", text: string } or { kind: "schema-correction", message: string }.]',
                    },
                  ],
                  details: undefined,
                });
                return;
              }
            }
            const absolutePath = await resolveReadPathAsync(path, cwd);
            if (aborted) return;
            // Check if file exists and is readable.
            await ops.access(absolutePath);
            if (aborted) return;
            const mimeType = ops.detectImageMimeType
              ? await ops.detectImageMimeType(absolutePath)
              : undefined;
            let content: (TextContent | ImageContent)[];
            let details: ReadToolDetails | undefined;
            const nonVisionImageNote = getNonVisionImageNote(ctx?.model);
            if (mimeType) {
              // Read image as binary.
              const buffer = await ops.readFile(absolutePath);
              if (buffer.length > MAX_INPUT_BYTES) {
                // Reject before decode: a small compressed file can expand into a
                // huge RGBA buffer in wasm memory (decode bomb).
                let textNote = `Read image file [${mimeType}]\n[Image omitted: file is ${formatSize(buffer.length)}, exceeds ${formatSize(MAX_INPUT_BYTES)} limit.]`;
                if (nonVisionImageNote) textNote += `\n${nonVisionImageNote}`;
                content = [{ type: "text", text: textNote }];
              } else {
                const processed = await processImage(buffer, mimeType, { autoResizeImages });
                if (!processed.ok) {
                  let textNote = `Read image file [${mimeType}]\n${processed.message}`;
                  if (nonVisionImageNote) textNote += `\n${nonVisionImageNote}`;
                  content = [{ type: "text", text: textNote }];
                } else {
                  let textNote = `Read image file [${processed.mimeType}]`;
                  if (processed.hints.length > 0) textNote += `\n${processed.hints.join("\n")}`;
                  if (nonVisionImageNote) textNote += `\n${nonVisionImageNote}`;
                  content = [
                    { type: "text", text: textNote },
                    { type: "image", data: processed.data, mimeType: processed.mimeType },
                  ];
                }
              }
            } else {
              // Read text content.
              const buffer = await ops.readFile(absolutePath);
              const textContent = buffer.toString("utf-8");
              const allLines = textContent.split("\n");
              const summary =
                offset === undefined && limit === undefined
                  ? structuralReadSummary(path, allLines, structuralSummaryThreshold)
                  : undefined;
              if (summary !== undefined) {
                content = [{ type: "text", text: summary }];
                details = { structuralSummary: { totalLines: allLines.length } };
              } else {
                const totalFileLines = allLines.length;
                // Apply offset if specified. Convert from 1-indexed input to 0-indexed array access.
                const startLine = offset ? Math.max(0, offset - 1) : 0;
                const startLineDisplay = startLine + 1;
                // Check if offset is out of bounds.
                if (startLine >= allLines.length) {
                  throw new Error(
                    `Offset ${offset} is beyond end of file (${allLines.length} lines total)`,
                  );
                }
                let selectedContent: string;
                let userLimitedLines: number | undefined;
                // If limit is specified by the user, honor it first. Otherwise truncateHead decides.
                if (limit !== undefined) {
                  const endLine = Math.min(startLine + limit, allLines.length);
                  selectedContent = allLines.slice(startLine, endLine).join("\n");
                  userLimitedLines = endLine - startLine;
                } else {
                  selectedContent = allLines.slice(startLine).join("\n");
                }
                // Apply truncation, respecting both line and byte limits.
                const truncation = truncateHead(selectedContent);
                let outputText: string;
                if (truncation.firstLineExceedsLimit) {
                  // First line alone exceeds the byte limit. Point the model at a bash fallback.
                  const firstLineSize = formatSize(
                    Buffer.byteLength(allLines[startLine] ?? "", "utf-8"),
                  );
                  outputText = `[Line ${startLineDisplay} is ${firstLineSize}, exceeds ${formatSize(DEFAULT_MAX_BYTES)} limit. Use bash: sed -n '${startLineDisplay}p' ${path} | head -c ${DEFAULT_MAX_BYTES}]`;
                  details = { truncation };
                } else if (truncation.truncated) {
                  // Truncation occurred. Build an actionable continuation notice.
                  const endLineDisplay = startLineDisplay + truncation.outputLines - 1;
                  const nextOffset = endLineDisplay + 1;
                  outputText = truncation.content;
                  if (truncation.truncatedBy === "lines") {
                    outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}. Use offset=${nextOffset} to continue.]`;
                  } else {
                    outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). Use offset=${nextOffset} to continue.]`;
                  }
                  details = { truncation };
                } else if (
                  userLimitedLines !== undefined &&
                  startLine + userLimitedLines < allLines.length
                ) {
                  // User-specified limit stopped early, but the file still has more content.
                  const remaining = allLines.length - (startLine + userLimitedLines);
                  const nextOffset = startLine + userLimitedLines + 1;
                  outputText = `${truncation.content}\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`;
                } else {
                  // No truncation and no remaining user-limited content.
                  outputText = truncation.content;
                }
                content = [{ type: "text", text: outputText }];
              }
            }

            if (aborted) return;
            signal?.removeEventListener("abort", onAbort);
            resolve({ content, details });
          } catch (error: unknown) {
            signal?.removeEventListener("abort", onAbort);
            if (!aborted) reject(error);
          }
        })();
      });
    },
  };
}

export function createReadTool(
  cwd: string,
  options?: ReadToolOptions,
): AgentTool<typeof readSchema> {
  return wrapToolDefinition(createReadToolDefinition(cwd, options));
}
