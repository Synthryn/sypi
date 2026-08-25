import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ImageContent, TextContent } from "@synthryn/sypi-ai/compat";
import {
  ASSIGNMENT_LINE,
  entropy,
  looksLikeSecretKey,
  maskValue,
  PLACEHOLDER,
  SECRET_VALUE_PATTERNS,
} from "./secrets.ts";

const MARKER_OPEN = "[redacted:";
const MARKER_CLOSE = "]";
const MARKER_PATTERN = /\[redacted:[^\]\r\n]+\]/g;
const TOKEN_PATTERN = /[A-Za-z0-9+/_-]{6,}/g;
const ENTROPY_MIN_LENGTH = 20;
const ENTROPY_MAX_LENGTH = 256;
const ENTROPY_MIN_BITS = 4.3;

function markerSpans(text: string): Array<readonly [number, number]> {
  return [...text.matchAll(MARKER_PATTERN)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);
}

function insideSpan(
  spans: readonly (readonly [number, number])[],
  start: number,
  end: number,
): boolean {
  return spans.some(([spanStart, spanEnd]) => start >= spanStart && end <= spanEnd);
}

function maskPrimary(text: string): { readonly masked: string; readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  const maskToken = (real: string): string => {
    const fake = maskValue(real);
    map.set(fake, real);
    return fake;
  };
  const lines = text.split("\n").map((line) => {
    const match = ASSIGNMENT_LINE.exec(line);
    if (match === null) return line;
    const prefix = match[1] ?? "";
    const key = match[2] ?? "";
    const quote = match[3] ?? "";
    let value = match[4] ?? "";
    if (!looksLikeSecretKey(key) || MARKER_PATTERN.test(value)) {
      MARKER_PATTERN.lastIndex = 0;
      return line;
    }
    let trailing = "";
    const closing = quote === "" ? /\s*(#.*)?$/ : new RegExp(`${quote}\\s*[,;]?\\s*(#.*)?$`);
    const end = closing.exec(value);
    if (end !== null && end.index >= 0) {
      trailing = value.slice(end.index);
      value = value.slice(0, end.index);
    }
    if (value === "" || PLACEHOLDER.test(value) || value.length < 6) return line;
    return `${prefix}${quote}${maskToken(value)}${trailing}`;
  });
  let masked = lines.join("\n");
  for (const pattern of SECRET_VALUE_PATTERNS) {
    const spans = markerSpans(masked);
    masked = masked.replace(new RegExp(pattern.source, "g"), (token: string, offset: number) =>
      insideSpan(spans, offset, offset + token.length) || map.has(token) ? token : maskToken(token),
    );
  }
  return { masked, map };
}

function looksHighEntropy(token: string): boolean {
  if (token.length < ENTROPY_MIN_LENGTH || token.length > ENTROPY_MAX_LENGTH) return false;
  if (!/[0-9]/.test(token) || !/[A-Za-z]/.test(token)) return false;
  return entropy(token) >= ENTROPY_MIN_BITS;
}

export class SecretMemory {
  private readonly hashes = new Set<string>();
  private readonly lengths = new Set<number>();

  private static hash(value: string): string {
    return createHash("sha256").update(value).digest("hex");
  }

  remember(value: string): void {
    if (value.length === 0) return;
    this.hashes.add(SecretMemory.hash(value));
    this.lengths.add(value.length);
  }

  recalls(value: string): boolean {
    return this.lengths.has(value.length) && this.hashes.has(SecretMemory.hash(value));
  }
}

export class SecretAllowlist {
  private readonly values: Set<string>;
  private readonly patterns: RegExp[] = [];

  constructor(values: Iterable<string> = [], patterns: Iterable<string> = []) {
    this.values = new Set(values);
    for (const source of patterns) {
      try {
        this.patterns.push(new RegExp(source));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
  }

  allows(value: string): boolean {
    return this.values.has(value) || this.patterns.some((pattern) => pattern.test(value));
  }
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((member): member is string => typeof member === "string")
    : [];
}

function loadAllowlist(agentDir: string): SecretAllowlist {
  const path = join(agentDir, "redact-allowlist.json");
  if (!existsSync(path)) return new SecretAllowlist();
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return new SecretAllowlist();
    const record = parsed as Record<string, unknown>;
    return new SecretAllowlist(stringArray(record["values"]), stringArray(record["patterns"]));
  } catch {
    return new SecretAllowlist();
  }
}

function longestFirst<T>(values: Iterable<T>, length: (value: T) => number): T[] {
  const ordered: T[] = [];
  for (const value of values) {
    const index = ordered.findIndex((candidate) => length(candidate) < length(value));
    if (index === -1) ordered.push(value);
    else ordered.splice(index, 0, value);
  }
  return ordered;
}

function maskSecondary(
  masked: string,
  map: Map<string, string>,
  memory: SecretMemory,
  allowlist: SecretAllowlist,
): string {
  const restorable = longestFirst(
    [...map].filter(([, real]) => allowlist.allows(real)),
    ([fake]) => fake.length,
  );
  let output = masked;
  for (const [fake, real] of restorable) {
    output = output.split(fake).join(real);
    map.delete(fake);
  }
  const protectedSpans = markerSpans(output);
  for (const fake of map.keys()) {
    let offset = output.indexOf(fake);
    while (offset !== -1) {
      protectedSpans.push([offset, offset + fake.length]);
      offset = output.indexOf(fake, offset + fake.length);
    }
  }
  output = output.replace(TOKEN_PATTERN, (token: string, offset: number) => {
    if (insideSpan(protectedSpans, offset, offset + token.length)) return token;
    if (map.has(token) || allowlist.allows(token)) return token;
    if (!memory.recalls(token) && !looksHighEntropy(token)) return token;
    const fake = maskValue(token);
    map.set(fake, token);
    return fake;
  });
  for (const real of map.values()) memory.remember(real);
  return output;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wrapMarkers(masked: string, map: ReadonlyMap<string, string>): string {
  if (map.size === 0) return masked;
  const fakes = longestFirst(map.keys(), (fake) => fake.length);
  const pattern = new RegExp(fakes.map(escapeRegExp).join("|"), "g");
  return masked.replace(pattern, (match) => `${MARKER_OPEN}${match}${MARKER_CLOSE}`);
}

export interface ToolResultRedactionInput {
  readonly content: readonly (TextContent | ImageContent)[];
}

export interface ToolResultRedaction {
  readonly content: (TextContent | ImageContent)[];
  readonly changed: boolean;
}

/** Session-owned mandatory masking for model-visible tool results. */
export class ToolResultRedactor {
  private readonly memory = new SecretMemory();
  private allowlist: SecretAllowlist | undefined;
  private readonly agentDir: string;

  constructor(agentDir: string) {
    this.agentDir = agentDir;
  }

  apply(input: ToolResultRedactionInput): ToolResultRedaction {
    const allowlist = (this.allowlist ??= loadAllowlist(this.agentDir));
    let changed = false;
    const content = input.content.map((block): TextContent | ImageContent => {
      if (block.type !== "text") return block;
      const { masked, map } = maskPrimary(block.text);
      const secondary = maskSecondary(masked, map, this.memory, allowlist);
      const text = wrapMarkers(secondary, map);
      if (text === block.text) return block;
      changed = true;
      return { ...block, text };
    });
    return { content, changed };
  }
}
