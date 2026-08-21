import { sha256Text } from "@sytui/spec";
import { analyzeLineBreaks } from "./line-break.ts";
import {
  materializeCluster,
  materializeClusters,
  buildSegmentation,
} from "./unicode-segmentation.ts";
import type { LineBreakOpportunity } from "./line-break-types.ts";
import type {
  RawCluster,
  UnicodeCell,
  UnicodeCluster,
  UnicodeDiagnostic,
  UnicodeProfile,
  UnicodeRenderRequest,
  UnicodeRenderResult,
  UnicodeSpan,
} from "./unicode-types.ts";

export function renderClusters(
  rawClusters: readonly RawCluster[],
  profile: UnicodeProfile,
  request: UnicodeRenderRequest,
  baseDiagnostics: readonly UnicodeDiagnostic[],
  sourceLength: number,
): UnicodeRenderResult {
  const columns = request.columns;
  const rows = request.rows;
  const wrap = request.wrap ?? true;
  const semanticOwner = request.semanticOwner ?? "0";
  const hitOwner = request.hitOwner ?? null;
  const spans: UnicodeSpan[] = [];
  const cells: UnicodeCell[] = [];
  const diagnostics = [...baseDiagnostics];
  let row = 0;
  let usedRows = 0;
  let spanIndex = 0;

  const lines = buildRenderLines(rawClusters, profile, request, wrap);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (line === undefined) continue;
    if (row >= rows) break;
    let column = line.initialColumn;
    for (let index = line.start; index < line.end; index += 1) {
      const raw = rawClusters[index];
      if (raw === undefined || raw.kind === "hard-break") continue;
      let cluster = materializeCluster(raw, profile, column);
      if (cluster.width > columns) {
        if (columns === 0) continue;
        cluster = replacementCluster(raw);
        appendWidthDiagnostic(diagnostics, raw);
      }

      if (column + cluster.width > columns || cluster.width === 0) continue;

      const id = `${semanticOwner}:span-${spanIndex}`;
      spanIndex += 1;
      const span = Object.freeze({
        id,
        row,
        startColumn: column,
        width: cluster.width,
        text: cluster.text,
        semanticOwner,
        hitOwner,
        sourceStart: cluster.sourceStart,
        sourceEnd: cluster.sourceEnd,
      });
      spans.push(span);
      cells.push(Object.freeze({ row, column, kind: "head", spanId: id }));
      for (let headOffset = 1; headOffset < cluster.width; headOffset += 1) {
        cells.push(
          Object.freeze({
            row,
            column: column + headOffset,
            kind: "continuation",
            spanId: id,
            headOffset,
          }),
        );
      }
      usedRows = Math.max(usedRows, row + 1);
      column += cluster.width;
    }

    if (line.hardBreak) {
      usedRows = Math.max(usedRows, row + 1);
      row += 1;
    } else if (lineIndex < lines.length - 1) {
      row += 1;
    }
  }

  const segmentation = buildSegmentation(
    profile,
    materializeClusters(rawClusters, profile, request.initialColumn ?? 0),
    diagnostics,
    sourceLength,
  );
  const result = {
    ...segmentation,
    columns,
    rows,
    usedRows,
    spans: Object.freeze(spans),
    cells: Object.freeze(cells),
  };
  const semanticHash = sha256Text(
    JSON.stringify({
      profile: result.profile,
      clusters: result.clusters,
      diagnostics: result.diagnostics,
      sourceLength: result.sourceLength,
      totalWidth: result.totalWidth,
      maxLineWidth: result.maxLineWidth,
      columns,
      rows,
      usedRows,
      spans: result.spans,
      cells: result.cells,
    }),
  );
  return Object.freeze({ ...result, semanticHash });
}

interface RenderLine {
  readonly start: number;
  readonly end: number;
  readonly initialColumn: number;
  readonly hardBreak: boolean;
}

function buildRenderLines(
  rawClusters: readonly RawCluster[],
  profile: UnicodeProfile,
  request: UnicodeRenderRequest,
  wrap: boolean,
): readonly RenderLine[] {
  const initialColumn = request.initialColumn ?? 0;
  if (!wrap) return splitHardBreaks(rawClusters, initialColumn);
  const boundaryKinds = canonicalBoundaryKinds(rawClusters);
  const lines: RenderLine[] = [];
  let lineStart = 0;
  let cursor = 0;
  let lineWidth = 0;
  let lineInitialColumn = initialColumn;
  let lastAllowed = -1;

  while (cursor < rawClusters.length) {
    const raw = rawClusters[cursor];
    if (raw === undefined) break;
    if (raw.kind === "hard-break") {
      lines.push(
        Object.freeze({
          start: lineStart,
          end: cursor,
          initialColumn: lineInitialColumn,
          hardBreak: true,
        }),
      );
      cursor += 1;
      lineStart = cursor;
      lineWidth = 0;
      lineInitialColumn = 0;
      lastAllowed = -1;
      continue;
    }

    const materialized = materializeCluster(raw, profile, lineInitialColumn + lineWidth);
    const measuredWidth =
      request.columns > 0 && materialized.width > request.columns ? 1 : materialized.width;
    const wouldOverflow =
      request.columns > 0 && lineInitialColumn + lineWidth + measuredWidth > request.columns;
    if (wouldOverflow && (lineWidth > 0 || lineInitialColumn > 0)) {
      if (lastAllowed >= lineStart) {
        lines.push(
          Object.freeze({
            start: lineStart,
            end: lastAllowed + 1,
            initialColumn: lineInitialColumn,
            hardBreak: false,
          }),
        );
        cursor = lastAllowed + 1;
      } else {
        lines.push(
          Object.freeze({
            start: lineStart,
            end: cursor,
            initialColumn: lineInitialColumn,
            hardBreak: false,
          }),
        );
      }
      lineStart = cursor;
      lineWidth = 0;
      lineInitialColumn = 0;
      lastAllowed = -1;
      continue;
    }

    lineWidth += measuredWidth;
    const boundary = boundaryKinds.get(cursor);
    if (boundary === "allowed") lastAllowed = cursor;
    if (boundary === "mandatory") {
      lines.push(
        Object.freeze({
          start: lineStart,
          end: cursor + 1,
          initialColumn: lineInitialColumn,
          hardBreak: true,
        }),
      );
      cursor += 1;
      lineStart = cursor;
      lineWidth = 0;
      lineInitialColumn = 0;
      lastAllowed = -1;
      continue;
    }
    cursor += 1;
  }

  if (lineStart < rawClusters.length) {
    lines.push(
      Object.freeze({
        start: lineStart,
        end: rawClusters.length,
        initialColumn: lineInitialColumn,
        hardBreak: false,
      }),
    );
  }
  return Object.freeze(lines);
}

function splitHardBreaks(
  rawClusters: readonly RawCluster[],
  initialColumn: number,
): readonly RenderLine[] {
  const lines: RenderLine[] = [];
  let start = 0;
  let lineInitialColumn = initialColumn;
  for (let index = 0; index < rawClusters.length; index += 1) {
    if (rawClusters[index]?.kind !== "hard-break") continue;
    lines.push(
      Object.freeze({
        start,
        end: index,
        initialColumn: lineInitialColumn,
        hardBreak: true,
      }),
    );
    start = index + 1;
    lineInitialColumn = 0;
  }
  if (start < rawClusters.length) {
    lines.push(
      Object.freeze({
        start,
        end: rawClusters.length,
        initialColumn: lineInitialColumn,
        hardBreak: false,
      }),
    );
  }
  return Object.freeze(lines);
}

function canonicalBoundaryKinds(
  rawClusters: readonly RawCluster[],
): ReadonlyMap<number, LineBreakOpportunity> {
  if (rawClusters.length === 0) return new Map<number, LineBreakOpportunity>();
  const canonicalText = rawClusters
    .flatMap((cluster) => cluster.units.map((unit) => unit.text))
    .join("");
  const analysis = analyzeLineBreaks(canonicalText);
  if (analysis.clusters.length !== rawClusters.length) {
    throw new Error("Unicode grapheme and line-break cluster counts diverged");
  }
  const kinds = new Map<number, LineBreakOpportunity>();
  for (const boundary of analysis.boundaries) {
    if (boundary.leftClusterIndex !== null && boundary.rightClusterIndex !== null) {
      kinds.set(boundary.leftClusterIndex, boundary.kind);
    }
  }
  return kinds;
}

function replacementCluster(raw: RawCluster): UnicodeCluster {
  return Object.freeze({
    text: "�",
    sourceStart: raw.sourceStart,
    sourceEnd: raw.sourceEnd,
    width: 1,
    kind: "replacement",
    lineBreakClass: raw.lineBreakClass,
  });
}

function appendWidthDiagnostic(diagnostics: UnicodeDiagnostic[], raw: RawCluster): void {
  if (diagnostics.some((diagnostic) => diagnostic.code === "SYTUI_UNICODE_CLUSTER_TOO_WIDE"))
    return;
  diagnostics.push(
    Object.freeze({
      code: "SYTUI_UNICODE_CLUSTER_TOO_WIDE" as const,
      sourceStart: raw.sourceStart,
      sourceEnd: raw.sourceEnd,
      count: 1,
      message: "cluster exceeds the viewport and was replaced with U+FFFD",
    }),
  );
}
