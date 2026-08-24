import type { DiffSpan, DiffSpanKind } from "./diff.ts";

export const MAX_DIFF_LINE_LENGTH = 16_384;
export const MAX_DIFF_SPANS_PER_LINE = 512;
export const DIFF_SPANS_TRUNCATION_MARKER = "... diff intraline spans truncated";

export function normalizeSpans(spans: readonly DiffSpan[]): readonly DiffSpan[] {
  if (!Array.isArray(spans)) throw new RangeError("diff spans must be an array");
  const normalized: DiffSpan[] = [];
  for (let index = 0; index < spans.length; index += 1) {
    const candidate: unknown = spans[index];
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new RangeError(`diff span ${String(index)} must be an object`);
    }
    const value = candidate as { readonly kind?: unknown; readonly text?: unknown };
    const kind = spanKind(value.kind);
    if (typeof value.text !== "string") {
      throw new RangeError(`diff span ${String(index)} must contain text`);
    }
    const text = boundedLine(value.text);
    if (text.length === 0) continue;
    appendSpan(normalized, { kind, text });
  }
  return Object.freeze(normalized);
}

export function requireSpansContent(
  spans: readonly DiffSpan[],
  content: string,
): readonly DiffSpan[] {
  if (spansText(spans) !== content) {
    throw new RangeError("diff spans must cover the line content exactly");
  }
  return spans;
}

export function spansText(spans: readonly DiffSpan[]): string {
  return spans.map((span) => span.text).join("");
}

export function boundedSpansText(spans: readonly DiffSpan[]): string {
  const maximum = Math.max(0, MAX_DIFF_LINE_LENGTH - DIFF_SPANS_TRUNCATION_MARKER.length - 1);
  let value = "";
  const limit = Math.min(spans.length, MAX_DIFF_SPANS_PER_LINE);
  for (let index = 0; index < limit && value.length < maximum; index += 1) {
    const candidate: unknown = spans[index];
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const text: unknown = (candidate as { readonly text?: unknown }).text;
    if (typeof text !== "string") continue;
    value += text.slice(0, maximum - value.length);
  }
  return boundedLine(value);
}

function appendSpan(spans: DiffSpan[], span: DiffSpan): void {
  const previous = spans[spans.length - 1];
  if (previous?.kind === span.kind) {
    spans[spans.length - 1] = { kind: span.kind, text: previous.text + span.text };
    return;
  }
  spans.push(span);
}

function spanKind(value: unknown): DiffSpanKind {
  switch (value) {
    case "added":
    case "removed":
    case "equal":
      return value;
    default:
      throw new RangeError("diff span kind must be added, removed, or equal");
  }
}

export function boundedLine(value: string): string {
  if (value.length <= MAX_DIFF_LINE_LENGTH && !hasDiffControlCharacter(value)) return value;
  let sanitized = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    const replacement = codePoint <= 0x1f || codePoint === 0x7f ? " " : character;
    if (sanitized.length + replacement.length > MAX_DIFF_LINE_LENGTH) break;
    sanitized += replacement;
    if (sanitized.length === MAX_DIFF_LINE_LENGTH) break;
  }
  return sanitized;
}

function hasDiffControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codePoint = value.charCodeAt(index);
    if (codePoint <= 0x1f || codePoint === 0x7f) return true;
  }
  return false;
}
