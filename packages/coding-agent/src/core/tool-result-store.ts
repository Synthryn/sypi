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
): { readonly kind: "schema-correction"; readonly message: string } {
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
