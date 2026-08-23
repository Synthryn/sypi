import { sha256Text } from "@sytui/spec";
import { lineBreakClass } from "./unicode-class.ts";
import { lineBreakClusterWidth } from "./unicode-width.ts";
import { wrapLineBreakRangesFromClusters } from "./line-break.ts";
import type { LineBreakCluster } from "./line-break-types.ts";
import {
  materializeCluster,
  materializeClusters,
  buildSegmentation,
} from "./unicode-segmentation.ts";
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
  if (!wrap || request.columns === 0) return splitHardBreaks(rawClusters, initialColumn);

  // Line-break classification and rendering segmentation must consume the
  // same grapheme sequence. Raw clusters retain decoded source offsets and
  // profile-specific widths; the canonical wrapper supplies only line ranges.
  const canonical = buildRenderLineBreakInput(rawClusters, profile);
  const canonicalText = canonical.text;
  const canonicalClusters = canonical.clusters;
  if (canonicalClusters.length !== rawClusters.length) {
    throw new Error("Unicode grapheme and line-break cluster counts diverged");
  }
  const wrapped = wrapLineBreakRangesFromClusters(
    {
      text: canonicalText,
      columns: request.columns,
      ambiguousWidth: profile.ambiguousWidth,
      clusterWidths: rawClusters.map((cluster) => cluster.width),
      initialColumn,
      tabSize: profile.tabSize,
    },
    canonicalClusters,
  );
  let boundaryCursor = 0;
  return Object.freeze(
    wrapped.map((line, lineIndex) => {
      const start = clusterBoundaryIndex(canonicalClusters, line.sourceStart, boundaryCursor);
      const end = clusterBoundaryIndex(canonicalClusters, line.sourceEnd, start);
      boundaryCursor = end;
      return Object.freeze({
        start,
        end,
        initialColumn: lineIndex === 0 ? initialColumn : 0,
        hardBreak: line.hardBreak,
      });
    }),
  );
}

interface RenderLineBreakInput {
  readonly text: string;
  readonly clusters: readonly LineBreakCluster[];
}

function buildRenderLineBreakInput(
  rawClusters: readonly RawCluster[],
  profile: UnicodeProfile,
): RenderLineBreakInput {
  const clusters: LineBreakCluster[] = [];
  const textParts: string[] = [];
  let sourceOffset = 0;
  for (const raw of rawClusters) {
    const first = raw.units[0];
    const codePoints = raw.units.map((unit) => unit.codePoint);
    const text =
      raw.kind === "text" || raw.kind === "replacement"
        ? raw.text
        : raw.units.map((unit) => unit.text).join("");
    textParts.push(text);
    const cluster = Object.freeze({
      text,
      sourceStart: sourceOffset,
      sourceEnd: sourceOffset + text.length,
      width: lineBreakClusterWidth(codePoints, profile.ambiguousWidth),
      lineBreakClass: lineBreakClass(first?.codePoint ?? 0xfffd),
    });
    clusters.push(cluster);
    sourceOffset += text.length;
  }
  return Object.freeze({ clusters: Object.freeze(clusters), text: textParts.join("") });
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

function clusterBoundaryIndex(
  clusters: readonly { readonly sourceStart: number }[],
  offset: number,
  fromIndex: number,
): number {
  let index = fromIndex;
  while (index < clusters.length) {
    const cluster = clusters[index];
    if (cluster === undefined || cluster.sourceStart >= offset) break;
    index += 1;
  }
  return index;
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
