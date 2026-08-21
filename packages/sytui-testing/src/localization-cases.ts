import type { CellFrame, SceneSnapshot } from "@sytui/spec";

import {
  LOCALIZATION_LAYERS,
  type LocalizationCase,
  type LocalizationEvidenceStatus,
  type LocalizationLayer,
  type LocalizationStage,
} from "./localization-types.ts";

export const FIELD_NAMES: Readonly<Record<LocalizationLayer, readonly string[]>> = Object.freeze({
  semantic: Object.freeze([
    "revision",
    "focusNode",
    "actionId",
    "selection",
    "errorCode",
    "cancellation",
    "generation",
    "portalOwner",
    "accessibleText",
    "closeReason",
  ]),
  "cell-layout": Object.freeze([
    "viewportColumns",
    "viewportRows",
    "panelWidth",
    "panelHeight",
    "spanOwner",
    "clipRect",
    "styleId",
    "hitOwner",
    "cursorIntent",
    "unicodeWidth",
  ]),
  "encoder-session": Object.freeze([
    "route",
    "modeLease",
    "transactionId",
    "writeOffset",
    "bytes",
    "backpressure",
    "capability",
    "cleanup",
    "boundary",
    "writerOutcome",
  ]),
});

const FIELD_EVIDENCE_STATUS: Readonly<
  Record<LocalizationLayer, Readonly<Record<string, LocalizationEvidenceStatus>>>
> = Object.freeze({
  semantic: Object.freeze({
    revision: "observed",
    focusNode: "observed",
    actionId: "observed",
    selection: "observed",
    errorCode: "unavailable",
    cancellation: "unavailable",
    generation: "observed",
    portalOwner: "unavailable",
    accessibleText: "observed",
    closeReason: "unavailable",
  }),
  "cell-layout": Object.freeze({
    viewportColumns: "observed",
    viewportRows: "observed",
    panelWidth: "derived",
    panelHeight: "derived",
    spanOwner: "observed",
    clipRect: "derived",
    styleId: "observed",
    hitOwner: "observed",
    cursorIntent: "observed",
    unicodeWidth: "observed",
  }),
  "encoder-session": Object.freeze({
    route: "unavailable",
    modeLease: "unavailable",
    transactionId: "observed",
    writeOffset: "observed",
    bytes: "observed",
    backpressure: "unavailable",
    capability: "unavailable",
    cleanup: "unavailable",
    boundary: "derived",
    writerOutcome: "observed",
  }),
});

export function parseCases(
  input: unknown,
):
  | { readonly ok: true; readonly cases: readonly LocalizationCase[] }
  | { readonly ok: false; readonly errors: readonly string[] } {
  if (!Array.isArray(input)) return { ok: false, errors: ["fixture is not an array"] };
  const errors: string[] = [];
  const ids = new Set<string>();
  const cases: LocalizationCase[] = [];
  input.forEach((value, index) => {
    if (!isRecord(value)) {
      errors.push(`case ${index} is not an object`);
      return;
    }
    const id = readString(value.id);
    const layer = readLayer(value.layer);
    const field = readString(value.field);
    const defect = readString(value.defect);
    const claim = readString(value.claim);
    const declaredStatus = readEvidenceStatus(value.evidenceStatus);
    if (id === null || layer === null || field === null || defect === null || claim === null) {
      errors.push(`case ${index} has an invalid field`);
      return;
    }
    if (value.evidenceStatus !== undefined && declaredStatus === null) {
      errors.push(`case ${index} has an invalid evidenceStatus`);
      return;
    }
    if (ids.has(id)) errors.push(`duplicate case id ${id}`);
    ids.add(id);
    if (!FIELD_NAMES[layer].includes(field)) {
      errors.push(`case ${index} targets unavailable ${layer} field ${field}`);
    }
    const inferredStatus = evidenceStatusFor(layer, field);
    if (declaredStatus !== null && declaredStatus !== inferredStatus) {
      errors.push(`case ${index} evidenceStatus does not match ${layer}.${field}`);
      return;
    }
    const evidenceStatus = declaredStatus ?? inferredStatus;
    cases.push(Object.freeze({ id, layer, field, defect, claim, evidenceStatus }));
  });
  if (cases.length !== 30) errors.push(`expected 30 cases, received ${cases.length}`);
  for (const layer of LOCALIZATION_LAYERS) {
    if (countLayer(cases, layer) !== 10) errors.push(`expected 10 ${layer} cases`);
  }
  return errors.length === 0
    ? { ok: true, cases: Object.freeze(cases) }
    : { ok: false, errors: Object.freeze(errors) };
}

export function countLayer(cases: readonly LocalizationCase[], layer: LocalizationLayer): number {
  return cases.filter((candidate) => candidate.layer === layer).length;
}

export function evidenceStatusFor(
  layer: LocalizationLayer,
  field: string,
): LocalizationEvidenceStatus {
  return FIELD_EVIDENCE_STATUS[layer][field] ?? "unavailable";
}

export function mutateScene(scene: SceneSnapshot, candidate: LocalizationCase): SceneSnapshot {
  const revision = candidate.field === "revision" ? "1" : scene.revision;
  const baseRevision = candidate.field === "revision" ? "1" : scene.baseRevision;
  const nodes =
    candidate.field === "revision"
      ? scene.nodes
      : scene.nodes.map((node, index) =>
          index === 0 ? Object.freeze({ ...node, id: `${node.id}0` }) : node,
        );
  return Object.freeze({ ...scene, revision, baseRevision, nodes: Object.freeze(nodes) });
}

export function mutateFrame(frame: CellFrame, candidate: LocalizationCase): CellFrame {
  switch (candidate.field) {
    case "viewportColumns":
      return Object.freeze({ ...frame, columns: frame.columns + 1 });
    case "viewportRows":
      return Object.freeze({ ...frame, rows: frame.rows + 1 });
    case "panelWidth":
      return mutateFirstSpan(frame, { width: (span) => span.width + 1 });
    case "panelHeight":
      return Object.freeze({ ...frame, rows: frame.rows + 1 });
    case "spanOwner":
      return mutateFirstSpan(frame, { semanticOwner: () => "2" });
    case "clipRect":
      return mutateFirstSpan(frame, { startColumn: (span) => span.startColumn + 1 });
    case "styleId":
      return Object.freeze({
        ...frame,
        styles: Object.freeze(
          frame.styles.map((style, index) =>
            index === 0 ? Object.freeze({ ...style, foreground: "broken" }) : style,
          ),
        ),
      });
    case "hitOwner":
      return mutateFirstSpan(frame, { hitOwner: () => "2" });
    case "cursorIntent":
      return Object.freeze({
        ...frame,
        cursor:
          frame.cursor === null
            ? null
            : Object.freeze({ ...frame.cursor, visible: !frame.cursor.visible }),
      });
    case "unicodeWidth":
      return mutateFirstSpan(frame, { width: (span) => span.width + 1 });
    default:
      return Object.freeze({ ...frame, frameId: "1" });
  }
}

export function mutateTransaction(
  transaction: {
    readonly transactionId: string;
    readonly targetFrameId: string;
    readonly encodedBase64: string;
    readonly bytes: readonly number[];
    readonly writeBoundaries: readonly number[];
  },
  candidate: LocalizationCase,
) {
  switch (candidate.field) {
    case "route":
      return Object.freeze({ ...transaction, targetFrameId: "stale-route" });
    case "modeLease":
      return Object.freeze({ ...transaction, writeBoundaries: Object.freeze([1]) });
    case "transactionId":
      return Object.freeze({ ...transaction, transactionId: "stale-transaction" });
    case "bytes":
    case "capability":
      return Object.freeze({ ...transaction, encodedBase64: "AA==", bytes: Object.freeze([0]) });
    case "boundary":
      return Object.freeze({
        ...transaction,
        writeBoundaries: Object.freeze([transaction.bytes.length]),
      });
    case "cleanup":
      return Object.freeze({ ...transaction, targetFrameId: "cleanup-not-restored" });
    case "writeOffset":
    case "backpressure":
    case "writerOutcome":
      return transaction;
    default:
      return Object.freeze({ ...transaction, targetFrameId: "changed-target" });
  }
}

export function isWriterDefect(candidate: LocalizationCase): boolean {
  return (
    candidate.field === "writeOffset" ||
    candidate.field === "backpressure" ||
    candidate.field === "writerOutcome"
  );
}

export function mutateReceipt(
  receipt: {
    readonly acceptedByteOffset: number;
    readonly outcome: "accepted" | "short-write" | "failed";
  },
  transaction: { readonly bytes: readonly number[] },
  candidate: LocalizationCase,
) {
  if (candidate.field === "writeOffset" || candidate.field === "backpressure") {
    return Object.freeze({
      acceptedByteOffset: Math.max(0, transaction.bytes.length - 1),
      outcome: "short-write" as const,
    });
  }
  return Object.freeze({
    acceptedByteOffset: receipt.acceptedByteOffset,
    outcome: "failed" as const,
  });
}

export function stageForCase(candidate: LocalizationCase): LocalizationStage {
  if (candidate.layer === "semantic") return "scene";
  if (candidate.layer === "cell-layout") return "cell-frame";
  return isWriterDefect(candidate) ? "write" : "transaction";
}

export function layerForStage(stage: LocalizationStage): LocalizationLayer {
  if (stage === "scene" || stage === "render") return "semantic";
  if (stage === "cell-frame") return "cell-layout";
  return "encoder-session";
}

export function stageOrder(stage: LocalizationStage): number {
  return ["scene", "render", "cell-frame", "transaction", "write"].indexOf(stage);
}

function mutateFirstSpan(
  frame: CellFrame,
  patch: Partial<{
    readonly width: (span: CellFrame["spans"][number]) => number;
    readonly startColumn: (span: CellFrame["spans"][number]) => number;
    readonly semanticOwner: () => string;
    readonly hitOwner: () => string;
  }>,
): CellFrame {
  const first = frame.spans[0];
  if (first === undefined) return Object.freeze({ ...frame, frameId: "1" });
  const span = Object.freeze({
    ...first,
    ...(patch.width === undefined ? {} : { width: patch.width(first) }),
    ...(patch.startColumn === undefined ? {} : { startColumn: patch.startColumn(first) }),
    ...(patch.semanticOwner === undefined ? {} : { semanticOwner: patch.semanticOwner() }),
    ...(patch.hitOwner === undefined ? {} : { hitOwner: patch.hitOwner() }),
  });
  return Object.freeze({ ...frame, spans: Object.freeze([span, ...frame.spans.slice(1)]) });
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readLayer(value: unknown): LocalizationLayer | null {
  if (value === "semantic" || value === "cell-layout" || value === "encoder-session") return value;
  return null;
}

function readEvidenceStatus(value: unknown): LocalizationEvidenceStatus | null {
  if (value === "observed" || value === "derived" || value === "unavailable") return value;
  if (value === undefined) return null;
  return null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
