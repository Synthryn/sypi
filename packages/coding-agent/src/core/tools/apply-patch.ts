import type { AgentTool } from "@synthryn/sypi-agent-core";
import { Type, type Static } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import type { AuthorizeProjectWriteOptions } from "../project-write-authority.ts";
import { bindTheme, card, span, tuiComponent } from "../tui/index.ts";
import {
  applyPatchTransaction,
  type PatchModel,
  type PatchTransactionFs,
} from "./patch-transaction.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

const BEGIN = "*** Begin Patch";
const END = "*** End Patch";
const EOF_MARKER = "*** End of File";
const OPENAI_MODEL_ID = /gpt|codex|o[0-9]/i;

export class ApplyPatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApplyPatchError";
  }
}

export type PatchLineKind = "context" | "add" | "remove";

export interface PatchLine {
  readonly kind: PatchLineKind;
  readonly text: string;
}

export interface UpdateHunk {
  readonly header: string | undefined;
  readonly lines: PatchLine[];
}

export type ApplyPatchOperation =
  | { readonly type: "add"; readonly path: string; readonly lines: readonly string[] }
  | { readonly type: "delete"; readonly path: string }
  | { readonly type: "update"; readonly path: string; readonly hunks: readonly UpdateHunk[] };

export interface ParsedApplyPatch {
  readonly operations: readonly ApplyPatchOperation[];
}

type Builder =
  | { type: "add"; path: string; lines: string[] }
  | { type: "delete"; path: string }
  | { type: "update"; path: string; hunks: UpdateHunk[]; hunk: UpdateHunk | undefined };

function parseSectionHeader(
  line: string,
): { readonly type: "add" | "update" | "delete"; readonly path: string } | undefined {
  const headers: ReadonlyArray<readonly [string, "add" | "update" | "delete"]> = [
    ["*** Add File: ", "add"],
    ["*** Update File: ", "update"],
    ["*** Delete File: ", "delete"],
  ];
  for (const [prefix, type] of headers) {
    if (!line.startsWith(prefix)) continue;
    const path = line.slice(prefix.length).trim();
    if (path === "") throw new ApplyPatchError(`${prefix.trim()} requires a path`);
    return { type, path };
  }
  return undefined;
}

function parsePatchLine(line: string): PatchLine | undefined {
  if (line === "") return { kind: "context", text: "" };
  const prefix = line[0];
  const text = line.slice(1);
  if (prefix === " ") return { kind: "context", text };
  if (prefix === "+") return { kind: "add", text };
  if (prefix === "-") return { kind: "remove", text };
  return undefined;
}

function closeHunk(builder: { hunks: UpdateHunk[]; hunk: UpdateHunk | undefined }): void {
  if (builder.hunk !== undefined && builder.hunk.lines.length > 0) builder.hunks.push(builder.hunk);
  builder.hunk = undefined;
}

function flushBuilder(builder: Builder | undefined, operations: ApplyPatchOperation[]): void {
  if (builder === undefined) return;
  if (builder.type === "add") {
    operations.push({ type: "add", path: builder.path, lines: builder.lines });
    return;
  }
  if (builder.type === "delete") {
    operations.push({ type: "delete", path: builder.path });
    return;
  }
  closeHunk(builder);
  operations.push({ type: "update", path: builder.path, hunks: builder.hunks });
}

export function parseApplyPatch(text: string): ParsedApplyPatch {
  const lines = text.split("\n");
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "") continue;
    if (line.trim() === BEGIN) {
      start = index;
      break;
    }
    throw new ApplyPatchError(`apply_patch must start with "${BEGIN}"`);
  }
  if (start === -1) throw new ApplyPatchError(`apply_patch is missing "${BEGIN}"`);

  const operations: ApplyPatchOperation[] = [];
  let current: Builder | undefined;
  let sawEnd = false;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === END) {
      sawEnd = true;
      break;
    }
    if (line === EOF_MARKER) continue;
    const header = parseSectionHeader(line);
    if (header !== undefined) {
      flushBuilder(current, operations);
      if (header.type === "add") current = { type: "add", path: header.path, lines: [] };
      else if (header.type === "delete") current = { type: "delete", path: header.path };
      else current = { type: "update", path: header.path, hunks: [], hunk: undefined };
      continue;
    }
    if (current === undefined) {
      throw new ApplyPatchError(`apply_patch: line outside any file section: "${line}"`);
    }
    if (current.type === "add") {
      if (!line.startsWith("+")) {
        throw new ApplyPatchError(`Add File ${current.path}: line must start with "+": "${line}"`);
      }
      current.lines.push(line.slice(1));
      continue;
    }
    if (current.type === "delete") {
      throw new ApplyPatchError(`Delete File ${current.path} takes no body lines: "${line}"`);
    }
    if (line.startsWith("@@")) {
      closeHunk(current);
      const headerText = line.slice(2).trim();
      current.hunk = { header: headerText === "" ? undefined : headerText, lines: [] };
      continue;
    }
    const patchLine = parsePatchLine(line);
    if (patchLine === undefined) {
      throw new ApplyPatchError(`Update File ${current.path}: invalid patch line: "${line}"`);
    }
    if (current.hunk === undefined) current.hunk = { header: undefined, lines: [] };
    current.hunk.lines.push(patchLine);
  }
  if (!sawEnd) throw new ApplyPatchError(`apply_patch is missing "${END}"`);
  flushBuilder(current, operations);
  if (operations.length === 0) throw new ApplyPatchError("apply_patch contains no file sections");
  return { operations };
}

function splitLines(text: string): {
  readonly lines: readonly string[];
  readonly trailingNewline: boolean;
} {
  if (text === "") return { lines: [], trailingNewline: false };
  const trailingNewline = text.endsWith("\n");
  const body = trailingNewline ? text.slice(0, -1) : text;
  return { lines: body.split("\n"), trailingNewline };
}

function findBlock(lines: readonly string[], block: readonly string[], from: number): number {
  for (let index = from; index + block.length <= lines.length; index += 1) {
    if (block.every((line, offset) => lines[index + offset] === line)) return index;
  }
  return -1;
}

export function applyUpdatePatch(
  original: string,
  operation: Extract<ApplyPatchOperation, { type: "update" }>,
): string {
  if (operation.hunks.length === 0)
    throw new ApplyPatchError(`Update File ${operation.path}: no hunks`);
  const { lines, trailingNewline } = splitLines(original);
  const next = [...lines];
  let searchFrom = 0;
  for (const hunk of operation.hunks) {
    const oldBlock: string[] = [];
    const newBlock: string[] = [];
    for (const line of hunk.lines) {
      if (line.kind === "context") {
        oldBlock.push(line.text);
        newBlock.push(line.text);
      } else if (line.kind === "remove") {
        oldBlock.push(line.text);
      } else {
        newBlock.push(line.text);
      }
    }
    const nearby = hunk.header === undefined ? "" : ` (near "${hunk.header}")`;
    if (oldBlock.length === 0) {
      throw new ApplyPatchError(
        `Update File ${operation.path}: hunk has no context or removed lines to locate${nearby}`,
      );
    }
    const offset = findBlock(next, oldBlock, searchFrom);
    if (offset === -1) {
      throw new ApplyPatchError(
        `Update File ${operation.path}: context not found for hunk${nearby}`,
      );
    }
    next.splice(offset, oldBlock.length, ...newBlock);
    searchFrom = offset + newBlock.length;
  }
  return next.length === 0 ? "" : next.join("\n") + (trailingNewline ? "\n" : "");
}

export interface ApplyPatchOptions {
  readonly cwd: string;
  /** Optional host boundary for callers that need project-contained writes. */
  readonly projectWrite?: AuthorizeProjectWriteOptions;
  readonly fs?: PatchTransactionFs;
  readonly signal?: AbortSignal;
}

export interface AppliedPatchChange {
  readonly op: ApplyPatchOperation["type"];
  readonly path: string;
}

export async function applyParsedPatch(
  patch: ParsedApplyPatch,
  options: ApplyPatchOptions,
): Promise<readonly AppliedPatchChange[]> {
  const changes = await applyPatchTransaction(
    patch.operations.map((operation) => {
      if (operation.type === "add") {
        return {
          type: "add" as const,
          path: operation.path,
          content: operation.lines.join("\n") + (operation.lines.length > 0 ? "\n" : ""),
        };
      }
      if (operation.type === "delete") return { type: "delete" as const, path: operation.path };
      return {
        type: "update" as const,
        path: operation.path,
        update: (original: string) => applyUpdatePatch(original, operation),
      };
    }),
    options,
  );
  return changes.map((change) => {
    if (change.type === "write") {
      throw new ApplyPatchError("Apply-patch transaction returned an invalid write change");
    }
    return { op: change.type, path: change.path };
  });
}

export function isApplyPatchModel(model: PatchModel | undefined): boolean {
  if (model === undefined) return false;
  return model.provider === "openai" || OPENAI_MODEL_ID.test(model.id ?? "");
}

function readModel(context: ExtensionContext | undefined): PatchModel | undefined {
  const value: unknown = context?.model;
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const provider = typeof record["provider"] === "string" ? record["provider"] : undefined;
  const id = typeof record["id"] === "string" ? record["id"] : undefined;
  return provider === undefined && id === undefined
    ? undefined
    : {
        ...(provider === undefined ? {} : { provider }),
        ...(id === undefined ? {} : { id }),
      };
}

const applyPatchSchema = Type.Object({
  patch: Type.String({
    description:
      "A full apply_patch envelope containing Add File, Update File, or Delete File sections. Update hunks use context, remove, and add lines.",
  }),
});

export type ApplyPatchToolInput = Static<typeof applyPatchSchema>;
export type ApplyPatchToolDetails =
  | { readonly changes: readonly AppliedPatchChange[] }
  | { readonly deferred: true };

export interface ApplyPatchToolOptions {
  /** Optional host boundary for callers that need project-contained writes. */
  readonly projectWrite?: AuthorizeProjectWriteOptions;
  readonly fs?: PatchTransactionFs;
  readonly getModel?: () => PatchModel | undefined;
}

function patchTarget(input: unknown): string {
  if (typeof input !== "object" || input === null || !("patch" in input)) return "";
  const patch = input.patch;
  if (typeof patch !== "string") return "";
  return /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m.exec(patch)?.[1]?.trim() ?? "";
}

function textResult(result: {
  readonly content: readonly { readonly type: string; readonly text?: string }[];
}): string {
  return result.content
    .filter((content) => content.type === "text" && typeof content.text === "string")
    .map((content) => content.text)
    .join("\n");
}

function patchCard(
  title: string,
  status: string,
  body: readonly string[],
  theme: Parameters<NonNullable<ToolDefinition["renderCall"]>>[1],
) {
  const boundTheme = bindTheme(theme);
  return tuiComponent({
    render: card({
      title: span("toolTitle", boundTheme.bold(title)),
      status: span("muted", status),
      body,
      theme: boundTheme,
    }),
  });
}

export function createApplyPatchToolDefinition(
  cwd: string,
  options: ApplyPatchToolOptions,
): ToolDefinition<typeof applyPatchSchema, ApplyPatchToolDetails | undefined> {
  return {
    name: "apply_patch",
    label: "apply_patch",
    description: "Apply an atomic multi-file patch. Available only for supported OpenAI models.",
    promptSnippet: "Apply atomic multi-file patches",
    promptGuidelines: ["Use apply_patch for coordinated add, update, and delete operations."],
    parameters: applyPatchSchema,
    renderShell: "self",
    async execute(_toolCallId, input, signal, _onUpdate, context) {
      const model = readModel(context) ?? options.getModel?.();
      if (!isApplyPatchModel(model)) {
        return {
          content: [{ type: "text", text: "apply_patch inactive for current model; use edit" }],
          details: { deferred: true },
        };
      }
      try {
        const changes = await applyParsedPatch(parseApplyPatch(input.patch), {
          cwd,
          ...(options.projectWrite === undefined ? {} : { projectWrite: options.projectWrite }),
          ...(options.fs === undefined ? {} : { fs: options.fs }),
          ...(signal === undefined ? {} : { signal }),
        });
        return {
          content: [
            {
              type: "text",
              text: `applied ${changes.length} change(s)\n${changes.map((change) => `${change.op} ${change.path}`).join("\n")}`,
            },
          ],
          details: { changes },
        };
      } catch (error) {
        return {
          content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
          details: undefined,
          isError: true,
        };
      }
    },
    renderCall(args, theme) {
      const target = patchTarget(args);
      return patchCard("apply patch", "pending", [target === "" ? "patch" : target], theme);
    },
    renderResult(result, _options, theme, context) {
      const details = result.details;
      const body =
        details !== undefined && "changes" in details
          ? details.changes.map((change) => `${change.op} ${change.path}`)
          : [textResult(result) || (context.isError ? "apply patch failed" : "applied")];
      return patchCard("apply patch", context.isError ? "error" : "done", body, theme);
    },
  };
}

export function createApplyPatchTool(
  cwd: string,
  options: ApplyPatchToolOptions,
): AgentTool<typeof applyPatchSchema, ApplyPatchToolDetails | undefined> {
  return wrapToolDefinition(createApplyPatchToolDefinition(cwd, options));
}
