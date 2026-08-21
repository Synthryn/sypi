import { sha256Text } from "@sytui/spec";
import type {
  RawCluster,
  UnicodeCluster,
  UnicodeDiagnostic,
  UnicodeProfile,
  UnicodeSegmentation,
} from "./unicode-types.ts";

export function materializeClusters(
  clusters: readonly RawCluster[],
  profile: UnicodeProfile,
  initialColumn: number,
): readonly UnicodeCluster[] {
  let column = initialColumn;
  const result: UnicodeCluster[] = [];
  for (const raw of clusters) {
    const cluster = materializeCluster(raw, profile, column);
    result.push(cluster);
    if (cluster.kind === "hard-break") column = 0;
    else column += cluster.width;
  }
  return Object.freeze(result);
}

export function materializeCluster(
  raw: RawCluster,
  profile: UnicodeProfile,
  column: number,
): UnicodeCluster {
  const base = {
    text: raw.text,
    sourceStart: raw.sourceStart,
    sourceEnd: raw.sourceEnd,
    width: raw.width,
    kind: raw.kind,
    lineBreakClass: raw.lineBreakClass,
  } as const;
  if (raw.kind !== "tab") return Object.freeze(base);
  const width = profile.tabSize - (column % profile.tabSize || 0);
  return Object.freeze({ ...base, text: " ".repeat(width), width });
}

export function buildSegmentation(
  profile: UnicodeProfile,
  clusters: readonly UnicodeCluster[],
  diagnostics: readonly UnicodeDiagnostic[],
  sourceLength: number,
): UnicodeSegmentation {
  let totalWidth = 0;
  let lineWidth = 0;
  let maxLineWidth = 0;
  for (const cluster of clusters) {
    if (cluster.kind === "hard-break") {
      totalWidth += lineWidth;
      maxLineWidth = Math.max(maxLineWidth, lineWidth);
      lineWidth = 0;
    } else lineWidth += cluster.width;
  }
  totalWidth += lineWidth;
  maxLineWidth = Math.max(maxLineWidth, lineWidth);
  const value = {
    profile,
    clusters: Object.freeze([...clusters]),
    diagnostics: Object.freeze([...diagnostics]),
    sourceLength,
    totalWidth,
    maxLineWidth,
  };
  const semanticHash = sha256Text(JSON.stringify(value));
  return Object.freeze({ ...value, semanticHash });
}

export function malformedDiagnostics(
  ranges: readonly { readonly start: number; readonly end: number }[],
): readonly UnicodeDiagnostic[] {
  const first = ranges[0];
  if (first === undefined) return Object.freeze([]);
  return Object.freeze([
    Object.freeze({
      code: "SYTUI_UNICODE_MALFORMED_INPUT" as const,
      sourceStart: first.start,
      sourceEnd: first.end,
      count: ranges.length,
      message: "malformed Unicode input was replaced with U+FFFD",
    }),
  ]);
}
