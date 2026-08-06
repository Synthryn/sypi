import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { readProfileBlock, type EffectiveProfileOptions } from "./profile.ts";

export interface ToolResultLimits {
  readonly condenserMinTokens: number;
  readonly searchMinTokens: number;
  readonly webMinTokens: number;
  readonly mysqlKeepRows: number;
  readonly mcpHeadLines: number;
  readonly mcpTailLines: number;
  readonly hardResultBytes: number;
  readonly hardDetailsBytes: number;
}

/** AgentSession applies these bounds after every extension tool-result hook, never before. */
export const DEFAULT_TOOL_RESULT_LIMITS: ToolResultLimits = {
  condenserMinTokens: 400,
  searchMinTokens: 400,
  webMinTokens: 800,
  mysqlKeepRows: 20,
  mcpHeadLines: 25,
  mcpTailLines: 5,
  hardResultBytes: 131_072,
  hardDetailsBytes: 16_384,
};

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Read validated tool-result limits from the trusted effective profile. */
export function readToolResultLimits(options: EffectiveProfileOptions): ToolResultLimits {
  const block = readProfileBlock(options, "toolresult");
  if (block === undefined) return DEFAULT_TOOL_RESULT_LIMITS;
  const resolve = (key: keyof ToolResultLimits): number =>
    positiveInteger(block[key]) ?? DEFAULT_TOOL_RESULT_LIMITS[key];
  return {
    condenserMinTokens: resolve("condenserMinTokens"),
    searchMinTokens: resolve("searchMinTokens"),
    webMinTokens: resolve("webMinTokens"),
    mysqlKeepRows: resolve("mysqlKeepRows"),
    mcpHeadLines: resolve("mcpHeadLines"),
    mcpTailLines: resolve("mcpTailLines"),
    hardResultBytes: resolve("hardResultBytes"),
    hardDetailsBytes: resolve("hardDetailsBytes"),
  };
}

/** Conservative text-only token estimate shared by preflight result guards. */
export function estimateToolResultTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface ToolResultReadCacheInput {
  readonly toolName: string;
  readonly isError: boolean;
  readonly text: string;
  readonly input: Readonly<Record<string, unknown>>;
}

/** The read path accepted by the built-in tool and its compatibility alias. */
export function toolResultReadPath(input: Readonly<Record<string, unknown>>): string | undefined {
  const path = input["path"] ?? input["file_path"];
  return typeof path === "string" && path !== "" ? path : undefined;
}

/** Session-owned unchanged-read detector. It retains hashes, never result text. */
export class ToolResultReadCache {
  private readonly ledger = new Map<string, string>();

  matches(input: ToolResultReadCacheInput): boolean {
    return (
      input.toolName === "read" && !input.isError && toolResultReadPath(input.input) !== undefined
    );
  }

  /** Return the unchanged-read stub, or leave a first/changed read untouched. */
  apply(input: ToolResultReadCacheInput): string | undefined {
    const path = toolResultReadPath(input.input);
    // The path re-check is what matches() already proved; it is here for the narrowing.
    if (!this.matches(input) || path === undefined) return undefined;
    const hash = createHash("sha256").update(input.text).digest("hex").slice(0, 16);
    const seen = this.ledger.get(path);
    if (seen === hash) {
      return (
        `(read: ${path} unchanged since an earlier read this session - ` +
        `reuse that content, or read a line range for a fresh copy)`
      );
    }
    this.ledger.set(path, hash);
    return undefined;
  }

  clear(): void {
    this.ledger.clear();
  }
}

export interface ToolResultCondensation {
  readonly text: string;
  readonly lossy: boolean;
  readonly notes: readonly string[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Describe one lossy rewrite and name its recovery path when one exists. */
export function toolResultTruncationNote(
  original: string,
  condensed: string,
  notes: readonly string[],
  recoveryPath?: string,
): string {
  const what = notes.length === 0 ? "output truncated" : notes.join("; ");
  const kept =
    `kept ${condensed.split("\n").length} of ${original.split("\n").length} lines, ` +
    `${formatBytes(Buffer.byteLength(condensed))} of ${formatBytes(Buffer.byteLength(original))}`;
  const how =
    recoveryPath === undefined
      ? "re-run with a narrower range or filter to see the rest"
      : `full output: ${recoveryPath} - grep it or read a line range from that file`;
  return `[sypi: ${what} - ${kept} - ${how}]`;
}

const SEARCH_RESULT_LINE = /^(.+?):\d+:/;
const SEARCH_SHAPE_RATIO = 0.7;
const SEARCH_SUMMARY_FILE_LIMIT = 100;

/** Condense an oversized core grep result to deterministic per-file counts. */
export function condenseToolResult(
  toolName: string,
  text: string,
  isError: boolean,
  limits: ToolResultLimits,
): ToolResultCondensation | undefined {
  if (toolName !== "grep" || isError || estimateToolResultTokens(text) <= limits.searchMinTokens) {
    return undefined;
  }
  const lines = text.split("\n").filter((line) => line.length > 0);
  if (lines.length === 0) return undefined;
  const counts = new Map<string, number>();
  let matched = 0;
  for (const line of lines) {
    const file = SEARCH_RESULT_LINE.exec(line)?.[1];
    if (file === undefined) continue;
    matched += 1;
    counts.set(file, (counts.get(file) ?? 0) + 1);
  }
  if (matched / lines.length < SEARCH_SHAPE_RATIO) return undefined;
  const entries = [...counts.entries()].toSorted((left, right) => {
    const countOrder = right[1] - left[1];
    if (countOrder !== 0) return countOrder;
    return left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0;
  });
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  const fileWord = entries.length === 1 ? "file" : "files";
  const shown = entries.slice(0, SEARCH_SUMMARY_FILE_LIMIT);
  const omitted = entries.length - shown.length;
  const body = shown
    .map(([file, count]) => `${file} — ${count} ${count === 1 ? "match" : "matches"}`)
    .join("\n");
  const remainder = omitted === 0 ? "" : `\n… ${omitted} more files omitted`;
  return {
    text: `${total} matches across ${entries.length} ${fileWord}:\n${body}${remainder}`,
    lossy: true,
    notes: [`${total} grep matches summarized to per-file counts`],
  };
}

const OVERSIZED_TOOL_RESULT_TOKENS = 1500;
const OVERSIZED_TOOL_RESULT_CHARS = OVERSIZED_TOOL_RESULT_TOKENS * 4;
const OVERSIZED_HEAD_LINES = 40;
const OVERSIZED_TAIL_LINES = 20;
const OVERSIZED_ERROR_LINES = 20;
const ERROR_LINE = /\b(error|errors|failed|failure|exception|panic|fatal|warning)\b/i;

function middleOutToolResult(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.ceil(maxChars / 2);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n… ${text.length - maxChars} chars elided …\n${text.slice(text.length - tail)}`;
}

/**
 * Condense an oversized non-read result to its head, signal-bearing middle
 * lines, and tail. This is the final generic fallback after specialised rules.
 */
export function condenseOversizedToolResult(
  toolName: string,
  text: string,
): ToolResultCondensation | undefined {
  if (toolName === "read" || estimateToolResultTokens(text) <= OVERSIZED_TOOL_RESULT_TOKENS) {
    return undefined;
  }
  const lines = text.split("\n");
  if (lines.length > OVERSIZED_HEAD_LINES + OVERSIZED_TAIL_LINES + 5) {
    const head = lines.slice(0, OVERSIZED_HEAD_LINES);
    const tail = lines.slice(lines.length - OVERSIZED_TAIL_LINES);
    const middle = lines.slice(OVERSIZED_HEAD_LINES, lines.length - OVERSIZED_TAIL_LINES);
    const errors = middle.filter((line) => ERROR_LINE.test(line)).slice(0, OVERSIZED_ERROR_LINES);
    const elided = middle.length - errors.length;
    const parts = [head.join("\n")];
    if (errors.length > 0) {
      parts.push(`… error/warning lines from the elided region …\n${errors.join("\n")}`);
    }
    parts.push(`… ${elided} lines elided …`);
    parts.push(tail.join("\n"));
    return {
      text: parts.join("\n"),
      lossy: true,
      notes: [`${elided} of ${lines.length} lines elided`],
    };
  }
  const condensed = middleOutToolResult(text, OVERSIZED_TOOL_RESULT_CHARS);
  if (condensed === text) return undefined;
  return { text: condensed, lossy: true, notes: ["oversized output truncated"] };
}

/** Collapse insignificant whitespace in an oversized web result without loss. */
export function condenseWebToolResult(
  toolName: string,
  text: string,
  limits: ToolResultLimits,
): ToolResultCondensation | undefined {
  if (toolName !== "web" || estimateToolResultTokens(text) <= limits.webMinTokens) return undefined;
  const lines: string[] = [];
  let blanks = 0;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/[ \t]+$/, "");
    if (line === "") {
      blanks += 1;
      if (blanks > 1) continue;
    } else {
      blanks = 0;
    }
    lines.push(line);
  }
  const condensed = lines.join("\n");
  return condensed === text ? undefined : { text: condensed, lossy: false, notes: [] };
}

/** Keep schema and leading rows from an oversized MySQL result set. */
export function condenseMysqlToolResult(
  toolName: string,
  text: string,
  limits: ToolResultLimits,
): ToolResultCondensation | undefined {
  if (toolName !== "mysql" || estimateToolResultTokens(text) <= limits.condenserMinTokens) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const rows = record["rows"];
  if (!Array.isArray(rows) || rows.length <= limits.mysqlKeepRows) return undefined;
  const kept = rows.slice(0, limits.mysqlKeepRows);
  const elided = rows.length - kept.length;
  const condensed = JSON.stringify(
    {
      fields: record["fields"],
      rowCount: record["rowCount"] ?? rows.length,
      rows: kept,
      _elided: `${elided} of ${rows.length} rows elided`,
    },
    null,
    2,
  );
  if (condensed.length >= text.length) return undefined;
  return {
    text: condensed,
    lossy: true,
    notes: [`mysql result trimmed to first ${kept.length} of ${rows.length} rows`],
  };
}

interface McpPruneResult {
  readonly value: unknown;
  readonly dropped: boolean;
}

const MCP_DROP_KEYS = new Set(["_meta", "annotations", "$schema", "jsonrpc"]);
const MCP_MAX_STRING_LENGTH = 400;
const MCP_MAX_ARRAY_ITEMS = 10;

function pruneMcpValue(value: unknown): McpPruneResult {
  if (typeof value === "string") {
    if (value.length <= MCP_MAX_STRING_LENGTH) return { value, dropped: false };
    const kept = value.slice(0, MCP_MAX_STRING_LENGTH);
    return {
      value: `${kept}… (${value.length - MCP_MAX_STRING_LENGTH} chars elided)`,
      dropped: true,
    };
  }
  if (Array.isArray(value)) {
    let dropped = false;
    const items = value.slice(0, MCP_MAX_ARRAY_ITEMS).map((item) => {
      const pruned = pruneMcpValue(item);
      if (pruned.dropped) dropped = true;
      return pruned.value;
    });
    if (value.length > MCP_MAX_ARRAY_ITEMS) {
      items.push(`… ${value.length - MCP_MAX_ARRAY_ITEMS} more items elided`);
      dropped = true;
    }
    return { value: items, dropped };
  }
  if (typeof value !== "object" || value === null) return { value, dropped: false };
  let dropped = false;
  const record: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (MCP_DROP_KEYS.has(key)) {
      dropped = true;
      continue;
    }
    const pruned = pruneMcpValue(child);
    if (pruned.dropped) dropped = true;
    record[key] = pruned.value;
  }
  return { value: record, dropped };
}

/** Trim verbose MCP JSON or collapse a long plain-text MCP result. */
export function condenseMcpToolResult(
  toolName: string,
  text: string,
  limits: ToolResultLimits,
): ToolResultCondensation | undefined {
  if (
    !/^mcp(?:$|[_-])/i.test(toolName) ||
    estimateToolResultTokens(text) <= limits.condenserMinTokens
  ) {
    return undefined;
  }
  const head = text.trimStart()[0];
  if (head === "{" || head === "[") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (parsed !== undefined) {
      const pruned = pruneMcpValue(parsed);
      if (pruned.dropped) {
        const condensed = JSON.stringify(pruned.value, null, 2);
        if (condensed.length < text.length) {
          return {
            text: condensed,
            lossy: true,
            notes: ["MCP result trimmed to signal-bearing fields"],
          };
        }
      }
    }
  }
  const lines = text.split("\n");
  if (lines.length <= limits.mcpHeadLines + limits.mcpTailLines + 5) return undefined;
  const elided = lines.length - limits.mcpHeadLines - limits.mcpTailLines;
  const condensed = [
    ...lines.slice(0, limits.mcpHeadLines),
    `… ${elided} lines elided …`,
    ...lines.slice(lines.length - limits.mcpTailLines),
  ].join("\n");
  if (condensed.length >= text.length) return undefined;
  return {
    text: condensed,
    lossy: true,
    notes: [`${elided} of ${lines.length} MCP output lines elided`],
  };
}

const OPENAPI_METHODS = new Set([
  "get",
  "put",
  "post",
  "delete",
  "patch",
  "head",
  "options",
  "trace",
]);

/** Reduce an oversized OpenAPI document to the endpoint names it exposes. */
export function condenseSwaggerToolResult(
  toolName: string,
  text: string,
  limits: ToolResultLimits,
): ToolResultCondensation | undefined {
  if (toolName !== "swagger" || estimateToolResultTokens(text) <= limits.condenserMinTokens) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const paths = (parsed as Record<string, unknown>)["paths"];
  if (typeof paths !== "object" || paths === null || Array.isArray(paths)) return undefined;
  const endpoints: string[] = [];
  for (const [route, operations] of Object.entries(paths)) {
    if (typeof operations !== "object" || operations === null || Array.isArray(operations))
      continue;
    for (const [method, operation] of Object.entries(operations)) {
      if (!OPENAPI_METHODS.has(method.toLowerCase())) continue;
      const label =
        typeof operation === "object" && operation !== null && !Array.isArray(operation)
          ? ((operation as Record<string, unknown>)["summary"] ??
            (operation as Record<string, unknown>)["operationId"])
          : undefined;
      const suffix = typeof label === "string" && label !== "" ? ` — ${label}` : "";
      endpoints.push(`${method.toUpperCase()} ${route}${suffix}`);
    }
  }
  if (endpoints.length === 0) return undefined;
  const condensed = `OpenAPI endpoints (${endpoints.length}):\n${endpoints.join("\n")}`;
  if (condensed.length >= text.length) return undefined;
  return {
    text: condensed,
    lossy: true,
    notes: [`swagger spec condensed to ${endpoints.length} endpoints`],
  };
}

const ESCAPE = String.fromCharCode(0x1b);
const BELL = String.fromCharCode(0x07);
const CARRIAGE_RETURN = String.fromCharCode(0x0d);
const TERMINAL_CONTROL = new RegExp(
  `${ESCAPE}\\][\\s\\S]*?(?:${BELL}|${ESCAPE}\\\\)|${ESCAPE}\\[[0-9;?=><!]*[ -/]*[@-~]`,
  "g",
);

/** Remove terminal presentation bytes and make an empty result explicit. */
export function normalizeToolResultText(text: string, isError: boolean): string {
  const unixEol = text.split(`${CARRIAGE_RETURN}\n`).join("\n");
  const rendered = unixEol
    .split("\n")
    .map((line) => {
      const segments = line.split(CARRIAGE_RETURN);
      return segments.at(-1) ?? "";
    })
    .join("\n")
    .replace(TERMINAL_CONTROL, "");
  if (rendered.trim() !== "") return rendered;
  return isError ? "(no output - command failed)" : "(no output)";
}

export interface BoundedText {
  readonly text: string;
  readonly bounded: boolean;
  readonly removedBytes: number;
}

export interface BoundedDetails {
  readonly details: unknown;
  readonly bounded: boolean;
  readonly removedBytes: number;
}

function utf8Prefix(text: string, bytes: number): string {
  const data = Buffer.from(text, "utf8");
  if (data.length <= bytes) return text;
  let end = Math.max(bytes, 0);
  while (end > 0 && (data[end] ?? 0) >> 6 === 0b10) end -= 1;
  return data.subarray(0, end).toString("utf8");
}

function utf8Suffix(text: string, bytes: number): string {
  const data = Buffer.from(text, "utf8");
  if (data.length <= bytes) return text;
  let start = Math.max(data.length - bytes, 0);
  while (start < data.length && (data[start] ?? 0) >> 6 === 0b10) start += 1;
  return data.subarray(start).toString("utf8");
}

/** Bound UTF-8 text without splitting a code point. The marker is included in the byte budget. */
export function boundToolResultText(
  text: string,
  maxBytes: number,
  markerFor?: (removedBytes: number) => string,
): BoundedText {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= maxBytes) return { text, bounded: false, removedBytes: 0 };
  const removedBytes = bytes - maxBytes;
  const marker = markerFor?.(removedBytes) ?? `\n[sypi: ${removedBytes} bytes elided]\n`;
  const markerBytes = Buffer.byteLength(marker, "utf8");
  if (maxBytes <= markerBytes) {
    return { text: utf8Prefix(marker, maxBytes), bounded: true, removedBytes };
  }
  const remaining = maxBytes - markerBytes;
  const head = Math.ceil(remaining / 2);
  const tail = remaining - head;
  return {
    text: `${utf8Prefix(text, head)}${marker}${utf8Suffix(text, tail)}`,
    bounded: true,
    removedBytes,
  };
}

/** Replace oversized structured details with a bounded diagnostic marker. */
export function boundToolResultDetails(details: unknown, maxBytes: number): BoundedDetails {
  if (details === undefined || details === null)
    return { details, bounded: false, removedBytes: 0 };
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(details);
  } catch {
    return { details, bounded: false, removedBytes: 0 };
  }
  if (serialized === undefined) return { details, bounded: false, removedBytes: 0 };
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes <= maxBytes) return { details, bounded: false, removedBytes: 0 };
  const removedBytes = bytes - maxBytes;
  return {
    details: `[sypi: structured details ${removedBytes} bytes over budget]`,
    bounded: true,
    removedBytes,
  };
}

/** Raw spill payloads may contain secrets; retain them for one day only. */
export const TOOL_RESULT_SPILL_TTL_MS = 24 * 60 * 60 * 1000;
const TOOL_RESULT_SPILL_PRUNE_THROTTLE_MS = 5 * 60 * 1000;

/** Product-state spill seam. Callers choose retention; this class only writes private, atomic payloads. */
export class ToolResultStateStore {
  readonly directory: string;
  private lastPruneMs: number | undefined;

  constructor(agentDir: string) {
    this.directory = join(agentDir, "toolresult");
  }

  /** Remove expired regular spill files without following path links. */
  prune(nowMs: number = Date.now()): void {
    if (!Number.isFinite(nowMs)) return;
    if (
      this.lastPruneMs !== undefined &&
      nowMs >= this.lastPruneMs &&
      nowMs - this.lastPruneMs < TOOL_RESULT_SPILL_PRUNE_THROTTLE_MS
    ) {
      return;
    }
    let directory: string;
    let names: string[];
    try {
      if (!lstatSync(this.directory).isDirectory()) return;
      directory = realpathSync(this.directory);
      if (!lstatSync(directory).isDirectory()) return;
      names = readdirSync(directory);
    } catch {
      return;
    }
    this.lastPruneMs = nowMs;
    const cutoff = nowMs - TOOL_RESULT_SPILL_TTL_MS;
    for (const name of names) {
      if (!name.endsWith(".txt")) continue;
      const path = join(directory, name);
      try {
        const stat = lstatSync(path);
        if (!stat.isFile()) continue;
        const realPath = realpathSync(path);
        if (dirname(realPath) !== directory) continue;
        if (stat.mtimeMs < cutoff) unlinkSync(realPath);
      } catch {
        // Entry vanished or became unreadable; leave it for a later sweep.
      }
    }
  }

  write(original: string): string | undefined {
    try {
      this.prune();
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      chmodSync(this.directory, 0o700);
      const id = createHash("sha256").update(original).digest("hex").slice(0, 12);
      const path = join(this.directory, `${id}.txt`);
      const temporary = join(this.directory, `.${id}.${process.pid}.tmp`);
      writeFileSync(temporary, original, { encoding: "utf8", mode: 0o600 });
      renameSync(temporary, path);
      return path;
    } catch {
      return undefined;
    }
  }
}

const TOOL_RESULT_VIRTUAL_PREFIX = "sypi://toolresult/";
const TOOL_RESULT_VIRTUAL_ID = /^[a-f0-9]{12}$/;
const TOOL_RESULT_VIRTUAL_DEFAULT_LINES = 200;
const TOOL_RESULT_VIRTUAL_MAX_BYTES = 16 * 1024;

function virtualRangeCorrection(
  path: string,
  lineCount: number,
): {
  readonly kind: "schema-correction";
  readonly message: string;
} {
  return {
    kind: "schema-correction",
    message: `use ${path}:1-${Math.max(1, lineCount)} with positive integer offset and limit`,
  };
}

function virtualToolResultPage(
  path: string,
  payload: string,
  offset: number | undefined,
  limit: number | undefined,
):
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "schema-correction"; readonly message: string } {
  const lines = payload.split("\n");
  const start = offset ?? 1;
  const count = limit ?? TOOL_RESULT_VIRTUAL_DEFAULT_LINES;
  if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(count) || count < 1) {
    return virtualRangeCorrection(path, lines.length);
  }
  if (start > lines.length) return virtualRangeCorrection(path, lines.length);
  const end = Math.min(lines.length, start - 1 + count);
  const next =
    end === lines.length
      ? ""
      : `\n[sypi: ${lines.length - end} lines elided; re-read ${path}:${end + 1}-${Math.min(lines.length, end + count)}]\n`;
  const contentBudget = Math.max(
    0,
    TOOL_RESULT_VIRTUAL_MAX_BYTES - Buffer.byteLength(next, "utf8"),
  );
  const bounded = boundToolResultText(
    lines.slice(start - 1, end).join("\n"),
    contentBudget,
    (removedBytes) =>
      `\n[sypi: ${removedBytes} bytes elided; re-read ${path}:${start}-${end} with a narrower limit]\n`,
  );
  return { kind: "text", text: `${bounded.text}${next}` };
}

/** Private read-route provider for retained tool-result spill files. */
export function createToolResultVirtualReadResolver(
  options: EffectiveProfileOptions,
):
  | ((request: {
      readonly path: string;
      readonly offset: number | undefined;
      readonly limit: number | undefined;
    }) =>
      | { readonly kind: "text"; readonly text: string }
      | { readonly kind: "schema-correction"; readonly message: string }
      | undefined)
  | undefined {
  if (
    !options.projectTrusted ||
    readProfileBlock(options, "toolresult")?.["virtualRead"] !== true
  ) {
    return undefined;
  }
  const store = new ToolResultStateStore(options.agentDir);
  return (request) => {
    if (!request.path.startsWith("sypi://toolresult")) return undefined;
    const id = request.path.slice(TOOL_RESULT_VIRTUAL_PREFIX.length);
    if (!TOOL_RESULT_VIRTUAL_ID.test(id)) {
      return { kind: "schema-correction", message: "use sypi://toolresult/<12-hex-id>" };
    }
    try {
      return virtualToolResultPage(
        request.path,
        readFileSync(join(store.directory, `${id}.txt`), "utf8"),
        request.offset,
        request.limit,
      );
    } catch {
      return { kind: "schema-correction", message: "tool-result capture is unavailable" };
    }
  };
}

export interface ToolResultLedgerEntry {
  readonly toolName: string;
  readonly originalTokens: number;
  readonly finalTokens: number;
  readonly lossy: boolean;
}

export interface ToolResultSessionLedger {
  record(entry: ToolResultLedgerEntry): void;
  snapshot(): readonly ToolResultLedgerEntry[];
  clear(): void;
}

/** Per-session, in-memory accounting only. No transcript or tool payload is retained. */
export function createToolResultSessionLedger(): ToolResultSessionLedger {
  const entries: ToolResultLedgerEntry[] = [];
  return {
    record(entry): void {
      entries.push({ ...entry });
    },
    snapshot(): readonly ToolResultLedgerEntry[] {
      return entries.map((entry) => ({ ...entry }));
    },
    clear(): void {
      entries.length = 0;
    },
  };
}
