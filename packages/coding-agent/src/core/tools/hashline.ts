import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { AgentTool } from "@synthryn/sypi-agent-core";
import { Type, type Static } from "typebox";
import type { ExtensionContext, ToolDefinition, ToolRenderer } from "../extensions/types.ts";
import type { AuthorizeProjectWriteOptions } from "../project-write-authority.ts";
import { bindTheme, card, span, toolCardExpandHint, tuiComponent } from "../tui/index.ts";
import type { PatchTransactionFs, PatchTransactionOptions } from "./patch-transaction.ts";
import { applyPatchTransaction } from "./patch-transaction.ts"; // oxlint-disable-line eslint/no-duplicate-imports -- oversize ceiling
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

export type HashlineMutationOperation = "replace" | "insert" | "delete";

export interface HashlineMutationInput {
  op: HashlineMutationOperation;
  path: string;
  anchor?: string;
  endAnchor?: string;
  text?: string;
  occurrence?: number;
}

export interface HashlineEditDetails {
  op: "anchors" | HashlineMutationOperation;
  path: string;
  startLine: number;
  endLine: number;
}

export interface HashlineResult {
  text: string;
  details: HashlineEditDetails;
}

export interface HashlineTransformResult extends HashlineResult {
  content: string;
}

interface AnchorMatch {
  index: number;
  relaxed?: boolean;
}

interface AnchorMiss {
  error: string;
}

export class HashlineEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HashlineEditError";
  }
}

export function lineHash(line: string): string {
  return createHash("sha256").update(line.trimEnd()).digest("hex").slice(0, 8);
}

function sourceLines(raw: string): { lines: string[]; trailingNewline: boolean } {
  const trailingNewline = raw.endsWith("\n");
  return {
    lines: trailingNewline ? raw.slice(0, -1).split("\n") : raw.split("\n"),
    trailingNewline,
  };
}

function isHexAnchor(anchor: string): boolean {
  return /^[0-9a-f]{8}$/.test(anchor);
}

function trigrams(value: string): Set<string> {
  const grams = new Set<string>();
  const normalized = value.trim();
  for (let index = 0; index + 3 <= normalized.length; index += 1) {
    grams.add(normalized.slice(index, index + 3));
  }
  return grams;
}

function nearestAnchors(lines: readonly string[], anchor: string): string {
  if (isHexAnchor(anchor)) {
    return "anchor hash not found — file changed since it was computed. Run op:anchors to refresh.";
  }
  const wanted = trigrams(anchor);
  const scored = lines
    .map((line, index) => {
      let score = 0;
      for (const gram of trigrams(line)) if (wanted.has(gram)) score += 1;
      return { index, line, score };
    })
    .filter((entry) => entry.score > 0)
    .toSorted((left, right) => right.score - left.score)
    .slice(0, 5);
  if (scored.length === 0) return "no similar lines found. Run op:anchors to list the file.";
  const listing = scored
    .map((entry) => `${lineHash(entry.line)}  L${entry.index + 1}  ${entry.line.trimEnd()}`)
    .join("\n");
  return `nearest candidates:\n${listing}`;
}

function candidateTable(lines: readonly string[], matches: readonly number[]): string {
  return matches
    .map((index, candidate) => {
      const line = lines[index] ?? "";
      return `  ${candidate + 1}  L${index + 1}  ${lineHash(line)}  ${line.trim()}`;
    })
    .join("\n");
}

function relaxedResolve(lines: readonly string[], anchor: string): AnchorMatch | AnchorMiss {
  if (isHexAnchor(anchor)) {
    return { error: `anchor not found: "${anchor}". ${nearestAnchors(lines, anchor)}` };
  }
  const target = anchor.trim();
  const matches: number[] = [];
  if (target.length > 0) {
    for (let index = 0; index < lines.length; index += 1) {
      if ((lines[index] ?? "").trim() === target) matches.push(index);
    }
  }
  if (matches.length === 1) return { index: matches[0] ?? 0, relaxed: true };
  if (matches.length > 1) {
    return {
      error:
        `no exact match; ${matches.length} lines match ignoring whitespace ` +
        `- pick one and use its hash:\n${candidateTable(lines, matches)}`,
    };
  }
  return { error: `anchor not found: "${anchor}". ${nearestAnchors(lines, anchor)}` };
}

function findAnchor(
  lines: readonly string[],
  anchor: string,
  occurrence: number | undefined,
): AnchorMatch | AnchorMiss {
  const target = anchor.trimEnd();
  const matches: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (lineHash(line) === anchor || line.trimEnd() === target) matches.push(index);
  }
  if (matches.length === 0) return relaxedResolve(lines, anchor);
  if (matches.length > 1 && occurrence === undefined) {
    return {
      error:
        `anchor matches ${matches.length} lines - pass occurrence 1-${matches.length} to pick one:\n` +
        candidateTable(lines, matches),
    };
  }
  const selected = matches[(occurrence ?? 1) - 1];
  return selected === undefined
    ? {
        error: `occurrence ${occurrence ?? 1} out of range - anchor matches ${matches.length} line(s)`,
      }
    : { index: selected };
}

function findAnchorFrom(
  lines: readonly string[],
  anchor: string,
  fromIndex: number,
): AnchorMatch | AnchorMiss {
  const target = anchor.trimEnd();
  const from = Math.max(0, fromIndex);
  for (let index = from; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (lineHash(line) === anchor || line.trimEnd() === target) return { index };
  }
  const relaxedTarget = anchor.trim();
  if (!isHexAnchor(anchor) && relaxedTarget.length > 0) {
    for (let index = from; index < lines.length; index += 1) {
      if ((lines[index] ?? "").trim() === relaxedTarget) return { index, relaxed: true };
    }
  }
  return {
    error:
      `end anchor not found at or after L${fromIndex + 1}: "${anchor}". ` +
      nearestAnchors(lines, anchor),
  };
}

function anchorRow(lines: readonly string[], index: number): string {
  const line = lines[index] ?? "";
  return `${lineHash(line)}  L${index + 1}  ${line.trimEnd()}`;
}

function anchorRows(lines: readonly string[], from: number, to: number): string[] {
  const rows: string[] = [];
  for (let index = Math.max(0, from); index <= Math.min(lines.length - 1, to); index += 1) {
    rows.push(anchorRow(lines, index));
  }
  return rows;
}

export function listHashlineAnchors(raw: string, path: string): HashlineResult {
  const { lines } = sourceLines(raw);
  return {
    text: anchorRows(lines, 0, lines.length - 1).join("\n"),
    details: { op: "anchors", path, startLine: 1, endLine: lines.length },
  };
}

const CONTEXT_LINES = 5;
const CONTEXT_MAX_LINES = 40;
const CONTEXT_MAX_BYTES = 4000;

function contextWindow(lines: readonly string[], changedFrom: number, changedTo: number): string {
  if (lines.length === 0) return "(file is now empty)";
  const anchorAt = Math.min(Math.max(0, changedFrom), lines.length - 1);
  const rows = anchorRows(
    lines,
    anchorAt - CONTEXT_LINES,
    Math.max(changedFrom, changedTo) + CONTEXT_LINES,
  );
  let kept = rows;
  while (
    kept.length > 1 &&
    (kept.length > CONTEXT_MAX_LINES ||
      Buffer.byteLength(kept.join("\n"), "utf8") > CONTEXT_MAX_BYTES)
  ) {
    kept = kept.slice(0, -1);
  }
  const elided = rows.length - kept.length;
  return elided === 0
    ? kept.join("\n")
    : [...kept, `… ${elided} more line(s) - run op:anchors for the full listing`].join("\n");
}

function isMarkdown(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

const FENCE = /^\s*```/;

function fenceLines(lines: readonly string[]): number[] {
  const indexes: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (FENCE.test(lines[index] ?? "")) indexes.push(index);
  }
  return indexes;
}

function fenceStraddle(lines: readonly string[], start: number, end: number): number | undefined {
  const inside = fenceLines(lines).filter((index) => index >= start && index <= end);
  return inside.length % 2 === 1 ? inside.at(-1) : undefined;
}

function fenceWarning(
  oldLines: readonly string[],
  newLines: readonly string[],
): string | undefined {
  if (fenceLines(oldLines).length % 2 === 1) return undefined;
  const after = fenceLines(newLines);
  if (after.length % 2 === 0) return undefined;
  const index = after.at(-1) ?? 0;
  return (
    `warning: code fence unmatched after edit (L${index + 1}: ${(newLines[index] ?? "").trim()}) ` +
    `- close it or restore the fence this edit removed`
  );
}

interface BracketPair {
  open: number;
  close: number;
}

interface BracketTally {
  round: BracketPair;
  square: BracketPair;
  curly: BracketPair;
}

function bracketTally(text: string): BracketTally {
  const tally: BracketTally = {
    round: { open: 0, close: 0 },
    square: { open: 0, close: 0 },
    curly: { open: 0, close: 0 },
  };
  for (const character of text) {
    if (character === "(") tally.round.open += 1;
    else if (character === ")") tally.round.close += 1;
    else if (character === "[") tally.square.open += 1;
    else if (character === "]") tally.square.close += 1;
    else if (character === "{") tally.curly.open += 1;
    else if (character === "}") tally.curly.close += 1;
  }
  return tally;
}

function isBalanced(tally: BracketTally): boolean {
  return (
    tally.round.open === tally.round.close &&
    tally.square.open === tally.square.close &&
    tally.curly.open === tally.curly.close
  );
}

function delta(pair: BracketPair, open: string, close: string): string | undefined {
  const difference = pair.close - pair.open;
  if (difference === 0) return undefined;
  return difference > 0 ? `+${difference} close ${close}` : `+${-difference} open ${open}`;
}

function bracketWarning(oldText: string, newText: string): string | undefined {
  const before = bracketTally(oldText);
  const after = bracketTally(newText);
  if (!isBalanced(before) || isBalanced(after)) return undefined;
  const parts = [
    delta(after.round, "(", ")"),
    delta(after.square, "[", "]"),
    delta(after.curly, "{", "}"),
  ].filter((part): part is string => part !== undefined);
  return `warning: brackets unbalanced after edit (${parts.join(", ")}) - verify structure`;
}

function resolvedAnchor(
  lines: readonly string[],
  input: HashlineMutationInput,
): { start: number; startRelaxed: boolean } {
  if (input.anchor === undefined) throw new HashlineEditError(`op:${input.op} requires an anchor`);
  if ((input.op === "replace" || input.op === "insert") && input.text === undefined) {
    throw new HashlineEditError(`op:${input.op} requires text`);
  }
  if (input.anchor.includes("\n") || (input.endAnchor?.includes("\n") ?? false)) {
    throw new HashlineEditError(
      "anchors are single-line - for a multi-line range set anchor to the first line and endAnchor to the last",
    );
  }
  if (input.op === "insert" && input.anchor === "@start") return { start: -1, startRelaxed: false };
  if (input.op === "insert" && input.anchor === "@end") {
    return { start: lines.length - 1, startRelaxed: false };
  }
  const found = findAnchor(lines, input.anchor, input.occurrence);
  if ("error" in found) throw new HashlineEditError(found.error);
  return { start: found.index, startRelaxed: found.relaxed === true };
}

export function transformHashlineEdit(
  raw: string,
  input: HashlineMutationInput,
): HashlineTransformResult {
  const { lines, trailingNewline } = sourceLines(raw);
  const { start, startRelaxed } = resolvedAnchor(lines, input);
  let end = start;
  let endRelaxed = false;
  if (input.endAnchor !== undefined && (input.op === "replace" || input.op === "delete")) {
    const found = findAnchorFrom(lines, input.endAnchor, start);
    if ("error" in found) throw new HashlineEditError(found.error);
    end = found.index;
    endRelaxed = found.relaxed === true;
    if (end < start) {
      throw new HashlineEditError(`endAnchor (L${end + 1}) is before anchor (L${start + 1})`);
    }
  }
  if ((startRelaxed || endRelaxed) && isMarkdown(input.path) && input.op !== "insert") {
    const fence = fenceStraddle(lines, start, end);
    if (fence !== undefined) {
      const rows = [...new Set([start, fence, end])]
        .toSorted((left, right) => left - right)
        .map((index) => anchorRow(lines, index))
        .join("\n");
      throw new HashlineEditError(
        `relaxed match L${start + 1}-L${end + 1} would split the code fence at L${fence + 1} ` +
          `- pass an anchor hash to target these lines exactly:\n${rows}`,
      );
    }
  }

  const next = [...lines];
  const newLines = input.text === undefined ? [] : input.text.split("\n");
  const startHash = lineHash(lines[start] ?? "");
  const endHash = lineHash(lines[end] ?? "");
  const range =
    end > start
      ? `L${start + 1}-L${end + 1} (anchor ${startHash} .. endAnchor ${endHash})`
      : `L${start + 1} (anchor ${startHash})`;
  let summary: string;
  if (input.op === "replace") {
    next.splice(start, end - start + 1, ...newLines);
    summary = `replaced ${range} with ${newLines.length} line(s)`;
  } else if (input.op === "insert") {
    next.splice(start + 1, 0, ...newLines);
    summary = `inserted ${newLines.length} line(s) after L${start + 1}`;
  } else {
    next.splice(start, end - start + 1);
    summary = `deleted ${range}`;
  }

  const nextText = next.join("\n");
  const changedFrom = input.op === "insert" ? start + 1 : start;
  const changedTo =
    input.op === "delete" ? start - 1 : changedFrom + Math.max(0, newLines.length - 1);
  const relaxedRange = end > start ? `L${start + 1}-L${end + 1}` : `L${start + 1}`;
  const disclosure =
    startRelaxed || endRelaxed ? `matched ${relaxedRange} (whitespace relaxed)` : undefined;
  const warnings = [
    bracketWarning(raw, nextText),
    isMarkdown(input.path) ? fenceWarning(lines, next) : undefined,
  ].filter((line): line is string => line !== undefined);
  return {
    content: nextText + (trailingNewline ? "\n" : ""),
    text: [summary, disclosure, contextWindow(next, changedFrom, changedTo), ...warnings]
      .filter((line): line is string => line !== undefined)
      .join("\n"),
    details: { op: input.op, path: input.path, startLine: start + 1, endLine: end + 1 },
  };
}

export async function applyHashlineEdit(
  input: HashlineMutationInput,
  options: PatchTransactionOptions,
): Promise<HashlineResult> {
  let result: HashlineTransformResult | undefined;
  await applyPatchTransaction(
    [
      {
        type: "update",
        path: input.path,
        update: (original) => {
          result = transformHashlineEdit(original, input);
          return result.content;
        },
      },
    ],
    options,
  );
  if (result === undefined) throw new HashlineEditError("hashline edit produced no result");
  return result;
}

const hashlineSchema = Type.Object({
  op: Type.Union(
    [
      Type.Literal("anchors"),
      Type.Literal("replace"),
      Type.Literal("insert"),
      Type.Literal("delete"),
    ],
    { description: "anchors: list line anchors · replace/insert/delete: apply an edit" },
  ),
  path: Type.String({ description: "File path (absolute or relative to cwd)" }),
  anchor: Type.Optional(
    Type.String({
      description:
        "Target line: its 8-hex anchor hash or the exact line text. " +
        'insert also accepts "@start" / "@end".',
    }),
  ),
  endAnchor: Type.Optional(
    Type.String({ description: "End of a multi-line region (replace/delete), inclusive" }),
  ),
  text: Type.Optional(Type.String({ description: "New content (replace/insert)" })),
  occurrence: Type.Optional(
    Type.Number({ description: "1-based pick when the anchor matches several lines" }),
  ),
});

export type HashlineToolInput = Static<typeof hashlineSchema>;

export interface HashlineToolOperations {
  readonly readFile: (path: string) => Promise<string>;
}

const defaultHashlineOperations: HashlineToolOperations = {
  readFile: (path) => readFile(path, "utf8"),
};

export interface HashlineToolOptions {
  readonly operations?: HashlineToolOperations;
  /** Optional host boundary for callers that need project-contained writes. */
  readonly projectWrite?: AuthorizeProjectWriteOptions;
  readonly fs?: PatchTransactionFs;
}

function contextProjectWrite(context: ExtensionContext): AuthorizeProjectWriteOptions {
  return {
    authority: {
      resolveTrust: () => ({
        projectRoot: context.cwd,
        projectTrusted: context.isProjectTrusted(),
      }),
      authorize: (request) =>
        request.projectTrusted
          ? { outcome: "allow" }
          : {
              outcome: "reject",
              reason: "hashline: edit requires a trusted project - trust it, then retry",
            },
    },
  };
}

function hashlinePath(path: string, context: ExtensionContext): string {
  return isAbsolute(path) ? path : join(context.cwd, path);
}

function hashlineFailure(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    details: undefined,
    isError: true as const,
  };
}

function resultText(result: {
  readonly content: readonly { readonly type: string; readonly text?: string }[];
}): string {
  return result.content
    .filter((content) => content.type === "text" && typeof content.text === "string")
    .map((content) => content.text)
    .join("\n");
}

function hashlineCard(
  status: string,
  body: readonly string[],
  theme: Parameters<NonNullable<ToolDefinition["renderCall"]>>[1],
  hint?: string,
) {
  const boundTheme = bindTheme(theme);
  return tuiComponent({
    render: card({
      title: span("toolTitle", boundTheme.bold("edit")),
      status: span(status === "error" ? "error" : "muted", status),
      body,
      ...(hint === undefined ? {} : { hint }),
      theme: boundTheme,
    }),
  });
}

/** Reusable hashline presentation, independent of filesystem execution. */
export function createHashlineToolRenderer(): ToolRenderer<
  typeof hashlineSchema,
  HashlineEditDetails | undefined
> {
  return {
    renderShell: "self",
    renderCall(args, theme) {
      return hashlineCard("pending", [args.path], theme);
    },
    renderResult(result, _options, theme, context) {
      const text = resultText(result);
      const lines = text === "" ? [context.isError ? "edit failed" : "done"] : text.split("\n");
      const body = context.expanded ? lines : lines.slice(0, 1);
      return hashlineCard(
        context.isError ? "error" : "done",
        body,
        theme,
        !context.expanded && lines.length > body.length ? toolCardExpandHint() : undefined,
      );
    },
  };
}

export function createHashlineToolDefinition(
  options: HashlineToolOptions = {},
): ToolDefinition<typeof hashlineSchema, HashlineEditDetails | undefined> {
  const operations = options.operations ?? defaultHashlineOperations;
  return {
    name: "edit",
    label: "Hashline Edit",
    description:
      "Edit files via content-hash line anchors. op:anchors lists `hash L# text` for a file; " +
      "op:replace/insert/delete apply edits addressed by anchor hash or exact line text. " +
      "Edits return fresh anchors for the touched region — no re-read needed.",
    parameters: hashlineSchema,
    ...createHashlineToolRenderer(),
    async execute(_toolCallId, input, signal, _onUpdate, context) {
      const path = hashlinePath(input.path, context);
      if (input.op === "anchors") {
        try {
          const result = listHashlineAnchors(await operations.readFile(path), path);
          return { content: [{ type: "text", text: result.text }], details: result.details };
        } catch {
          return hashlineFailure(`cannot read ${path}`);
        }
      }

      try {
        const mutation: HashlineMutationInput = {
          op: input.op,
          path,
          ...(input.anchor === undefined ? {} : { anchor: input.anchor }),
          ...(input.endAnchor === undefined ? {} : { endAnchor: input.endAnchor }),
          ...(input.text === undefined ? {} : { text: input.text }),
          ...(input.occurrence === undefined ? {} : { occurrence: input.occurrence }),
        };
        const result = await applyHashlineEdit(mutation, {
          cwd: context.cwd,
          projectWrite: options.projectWrite ?? contextProjectWrite(context),
          ...(options.fs === undefined ? {} : { fs: options.fs }),
          ...(signal === undefined ? {} : { signal }),
        });
        return { content: [{ type: "text", text: result.text }], details: result.details };
      } catch (error) {
        return hashlineFailure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

export function createHashlineTool(
  options: HashlineToolOptions = {},
): AgentTool<typeof hashlineSchema, HashlineEditDetails | undefined> {
  return wrapToolDefinition(createHashlineToolDefinition(options));
}
