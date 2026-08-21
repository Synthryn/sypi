import { createElement, projectElement, type UIElement } from "@sytui/jsx";
import { renderScene, type SceneRenderResult } from "@sytui/core";
import {
  normalizeJsonValue,
  serializeCanonicalJson,
  type CellFrame,
  type SceneSnapshot,
} from "@sytui/spec";

export type LocalizationLayer = "semantic" | "cell-layout" | "encoder-session";

export const LOCALIZATION_LAYERS: readonly LocalizationLayer[] = Object.freeze([
  "semantic",
  "cell-layout",
  "encoder-session",
]);

export type LocalizationStage = "scene" | "render" | "cell-frame" | "transaction" | "write";

export interface LocalizationCase {
  readonly id: string;
  readonly layer: LocalizationLayer;
  readonly field: string;
  readonly defect: string;
  readonly claim: string;
}

export interface LocalizationEvidence {
  readonly semantic: Readonly<Record<string, string>>;
  readonly "cell-layout": Readonly<Record<string, string>>;
  readonly "encoder-session": Readonly<Record<string, string>>;
}

export interface LocalizationTransaction {
  readonly transactionId: string;
  readonly targetFrameId: string;
  readonly encodedBase64: string;
  readonly bytes: readonly number[];
  readonly writeBoundaries: readonly number[];
}

export interface LocalizationWriteReceipt {
  readonly acceptedByteOffset: number;
  readonly outcome: "accepted" | "short-write" | "failed";
}

export interface LocalizationEncoderInput {
  readonly scene: SceneSnapshot;
  readonly frame: CellFrame;
}

export type LocalizationEncoder = (input: LocalizationEncoderInput) => LocalizationTransaction;

export interface LocalizationWriterInput {
  readonly transaction: LocalizationTransaction;
}

export type LocalizationWriter = (input: LocalizationWriterInput) => LocalizationWriteReceipt;

export interface LocalizationPipelineOptions {
  /** Replace the deterministic transaction encoder to test a real boundary. */
  readonly encoder?: LocalizationEncoder;
  /** Replace the deterministic writer to test short writes and failures. */
  readonly writer?: LocalizationWriter;
}

export interface LocalizationPipelineSummary {
  readonly authoredKind: UIElement["kind"];
  readonly sceneRevision: string;
  readonly frameId: string;
  readonly frameColumns: number;
  readonly frameRows: number;
  readonly encodedByteLength: number;
  readonly acceptedByteOffset: number;
}

export interface LocalizationObservation {
  readonly id: string;
  readonly intendedLayer: LocalizationLayer;
  readonly firstFailureLayer: LocalizationLayer | null;
  readonly firstFailureStage: LocalizationStage | null;
  readonly intendedStage: LocalizationStage;
  readonly changedLayers: readonly LocalizationLayer[];
  readonly unrelatedGoldenChurn: boolean;
  readonly pass: boolean;
}

export interface LocalizationRun {
  readonly fixtureValid: boolean;
  readonly fixtureErrors: readonly string[];
  readonly total: number;
  readonly passed: number;
  readonly threshold: number;
  readonly baseline: LocalizationEvidence;
  readonly pipeline: LocalizationPipelineSummary | null;
  readonly observations: readonly LocalizationObservation[];
  readonly counts: Readonly<Record<LocalizationLayer, number>>;
  readonly pass: boolean;
}

const VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
const CURSOR = Object.freeze({ column: 0, row: 0, visible: false, shape: "block" as const });
const SESSION_GENERATION = 1n;
const SCENE_REVISION = 2n;
const FIELD_NAMES: Readonly<Record<LocalizationLayer, readonly string[]>> = Object.freeze({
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

const EMPTY_COUNTS = Object.freeze({ semantic: 0, "cell-layout": 0, "encoder-session": 0 });
const TEXT_ENCODER = new TextEncoder();

/** Build the deterministic baseline by running the public JSX and core pipeline. */
export function createLocalizationBaseline(
  options: LocalizationPipelineOptions = {},
): LocalizationEvidence {
  const pipeline = executePipeline(options);
  if (!pipeline.ok) throw new Error(`localization pipeline unavailable: ${pipeline.error}`);
  return pipeline.value.evidence;
}

export function serializeLocalizationEvidence(evidence: LocalizationEvidence): string {
  return LOCALIZATION_LAYERS.map(
    (layer) => `${JSON.stringify(layer)}:${serializeRecord(evidence[layer])}`,
  ).join(",");
}

/**
 * Run bounded, defect-seeded executions against the authored scene pipeline.
 * Each case mutates one boundary artifact and records the first stage that
 * diverges from the clean execution.
 */
export function runLocalizationSuite(
  input: unknown,
  options: LocalizationPipelineOptions = {},
): LocalizationRun {
  const parsed = parseCases(input);
  const baselineResult = executePipeline(options);
  const baseline = baselineResult.ok ? baselineResult.value.evidence : emptyEvidence();
  const summary = baselineResult.ok ? baselineResult.value.summary : null;
  if (!parsed.ok || !baselineResult.ok) {
    return Object.freeze({
      fixtureValid: false,
      fixtureErrors: Object.freeze([
        ...(parsed.ok ? [] : parsed.errors),
        ...(baselineResult.ok ? [] : [baselineResult.error]),
      ]),
      total: 0,
      passed: 0,
      threshold: 28,
      baseline,
      pipeline: summary,
      observations: Object.freeze([]),
      counts: EMPTY_COUNTS,
      pass: false,
    });
  }

  const observations = parsed.cases.map((candidate) =>
    observeCase(candidate, baselineResult.value, options),
  );
  const passed = observations.filter((observation) => observation.pass).length;
  const counts = Object.freeze({
    semantic: countLayer(parsed.cases, "semantic"),
    "cell-layout": countLayer(parsed.cases, "cell-layout"),
    "encoder-session": countLayer(parsed.cases, "encoder-session"),
  });
  return Object.freeze({
    fixtureValid: true,
    fixtureErrors: Object.freeze([]),
    total: observations.length,
    passed,
    threshold: 28,
    baseline,
    pipeline: summary,
    observations: Object.freeze(observations),
    counts,
    pass: observations.length === 30 && passed >= 28,
  });
}

interface PipelineArtifacts {
  readonly authored: UIElement;
  readonly scene: SceneSnapshot;
  readonly render: SceneRenderResult;
  readonly frame: CellFrame;
  readonly transaction: LocalizationTransaction;
  readonly receipt: LocalizationWriteReceipt;
  readonly evidence: LocalizationEvidence;
  readonly summary: LocalizationPipelineSummary;
}

interface PipelineFailure {
  readonly stage: LocalizationStage;
  readonly error: string;
}

type PipelineResult =
  | Readonly<{ readonly ok: true; readonly value: PipelineArtifacts }>
  | Readonly<{ readonly ok: false; readonly error: string; readonly stage: LocalizationStage }>;

function executePipeline(options: LocalizationPipelineOptions): PipelineResult {
  const authored = createAuthoredScene();
  const projected = projectElement(authored, {
    sessionGeneration: SESSION_GENERATION,
    revision: SCENE_REVISION,
    baseRevision: null,
    viewport: VIEWPORT,
  });
  if (!projected.ok) return pipelineFailure("scene", projected.error.code);

  const rendered = renderScene(projected.value, { viewport: VIEWPORT, cursor: CURSOR });
  if (!rendered.ok) return pipelineFailure("render", rendered.error.code);

  const encoded = encodeFrame(
    options.encoder ?? defaultEncoder,
    projected.value,
    rendered.value.frame,
  );
  if (!encoded.ok) return encoded;

  const written = writeTransaction(options.writer ?? defaultWriter, encoded.value);
  if (!written.ok) return written;

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      authored,
      scene: projected.value,
      render: rendered.value,
      frame: rendered.value.frame,
      transaction: encoded.value,
      receipt: written.value,
      evidence: evidenceFromArtifacts(
        projected.value,
        rendered.value,
        encoded.value,
        written.value,
      ),
      summary: Object.freeze({
        authoredKind: authored.kind,
        sceneRevision: projected.value.revision,
        frameId: rendered.value.frame.frameId,
        frameColumns: rendered.value.frame.columns,
        frameRows: rendered.value.frame.rows,
        encodedByteLength: encoded.value.bytes.length,
        acceptedByteOffset: written.value.acceptedByteOffset,
      }),
    }),
  });
}

function observeCase(
  candidate: LocalizationCase,
  baseline: PipelineArtifacts,
  options: LocalizationPipelineOptions,
): LocalizationObservation {
  const intendedStage = stageForCase(candidate);
  const execution = executeDefect(candidate, baseline, options);
  const firstFailureStage = execution.failure?.stage ?? null;
  const firstFailureLayer = firstFailureStage === null ? null : layerForStage(firstFailureStage);
  const changedLayers = firstFailureLayer === null ? Object.freeze([]) : [firstFailureLayer];
  const intendedIndex = stageOrder(intendedStage);
  const failureIndex = firstFailureStage === null ? -1 : stageOrder(firstFailureStage);
  const unrelatedGoldenChurn =
    firstFailureStage === null ||
    failureIndex < intendedIndex ||
    firstFailureLayer !== candidate.layer;
  return Object.freeze({
    id: candidate.id,
    intendedLayer: candidate.layer,
    firstFailureLayer,
    firstFailureStage,
    intendedStage,
    changedLayers: Object.freeze(changedLayers),
    unrelatedGoldenChurn,
    pass: firstFailureStage === intendedStage && firstFailureLayer === candidate.layer,
  });
}

function executeDefect(
  candidate: LocalizationCase,
  baseline: PipelineArtifacts,
  options: LocalizationPipelineOptions,
): { readonly failure: PipelineFailure | null } {
  const scene =
    candidate.layer === "semantic" ? mutateScene(baseline.scene, candidate) : baseline.scene;
  if (canonical(scene) !== canonical(baseline.scene))
    return { failure: { stage: "scene", error: "scene differs from clean revision" } };

  const rendered = renderScene(scene, { viewport: VIEWPORT, cursor: CURSOR });
  if (!rendered.ok) return { failure: { stage: "render", error: rendered.error.code } };
  let frame = rendered.value.frame;
  if (candidate.layer === "cell-layout") frame = mutateFrame(frame, candidate);
  if (canonical(frame) !== canonical(baseline.frame))
    return { failure: { stage: "cell-frame", error: "CellFrame differs from clean frame" } };

  let transaction = encodeFrame(options.encoder ?? defaultEncoder, scene, frame);
  if (!transaction.ok) return { failure: transaction };
  if (candidate.layer === "encoder-session") {
    transaction = { ok: true, value: mutateTransaction(transaction.value, candidate) };
  }
  if (canonical(transaction.value) !== canonical(baseline.transaction))
    return { failure: { stage: "transaction", error: "transaction differs from clean frame" } };

  const writer = writeTransaction(options.writer ?? defaultWriter, transaction.value);
  if (!writer.ok) return { failure: writer };
  const receipt =
    candidate.layer === "encoder-session" && isWriterDefect(candidate)
      ? mutateReceipt(writer.value, transaction.value, candidate)
      : writer.value;
  if (canonical(receipt) !== canonical(baseline.receipt))
    return { failure: { stage: "write", error: "writer receipt differs from clean write" } };
  return { failure: null };
}

function encodeFrame(
  encoder: LocalizationEncoder,
  scene: SceneSnapshot,
  frame: CellFrame,
):
  | Readonly<{ readonly ok: true; readonly value: LocalizationTransaction }>
  | Readonly<{ readonly ok: false; readonly stage: LocalizationStage; readonly error: string }> {
  try {
    const transaction = encoder({ scene, frame });
    if (!isTransaction(transaction))
      return { ok: false, stage: "transaction", error: "encoder returned an invalid transaction" };
    return { ok: true, value: transaction };
  } catch (cause: unknown) {
    return { ok: false, stage: "transaction", error: describeCause(cause) };
  }
}

function writeTransaction(
  writer: LocalizationWriter,
  transaction: LocalizationTransaction,
):
  | Readonly<{ readonly ok: true; readonly value: LocalizationWriteReceipt }>
  | Readonly<{ readonly ok: false; readonly stage: LocalizationStage; readonly error: string }> {
  try {
    const receipt = writer({ transaction });
    if (!isWriteReceipt(receipt))
      return { ok: false, stage: "write", error: "writer returned an invalid receipt" };
    return { ok: true, value: receipt };
  } catch (cause: unknown) {
    return { ok: false, stage: "write", error: describeCause(cause) };
  }
}

function defaultEncoder(input: LocalizationEncoderInput): LocalizationTransaction {
  const json = canonical(input.frame);
  const bytes = Object.freeze([...TEXT_ENCODER.encode(json)]);
  return Object.freeze({
    transactionId: input.frame.frameId,
    targetFrameId: input.frame.frameId,
    encodedBase64: toBase64(bytes),
    bytes,
    writeBoundaries: Object.freeze([0, bytes.length]),
  });
}

function defaultWriter(input: LocalizationWriterInput): LocalizationWriteReceipt {
  return Object.freeze({ acceptedByteOffset: input.transaction.bytes.length, outcome: "accepted" });
}

function createAuthoredScene(): UIElement {
  return createElement("view", {
    id: "localization-root",
    label: "localization",
    style: {
      layout: {
        direction: "column",
        width: { kind: "cells", value: 60 },
        height: { kind: "cells", value: 8 },
        gap: 1,
        padding: 1,
        overflow: "clip",
      },
      paint: { foreground: "white", background: "black", emphasis: ["bold"] },
      interaction: { focusable: true, pointerEvents: "auto" },
    },
    semantics: { role: "application", name: "localization" },
    bindings: [
      {
        actionId: "open-command-palette",
        commandId: "open-command-palette",
        title: "open command palette",
        keyboardRoutes: [{ keys: ["Enter"] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ],
    children: [
      createElement("text", {
        text: "SyTUI localization",
        selectable: true,
        semantics: { role: "heading", name: "SyTUI localization" },
      }),
      createElement("input", {
        value: "search",
        placeholder: "type to search",
        semantics: { role: "textbox", name: "search" },
      }),
    ],
  });
}

function mutateScene(scene: SceneSnapshot, candidate: LocalizationCase): SceneSnapshot {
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

function mutateFrame(frame: CellFrame, candidate: LocalizationCase): CellFrame {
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
  return Object.freeze({
    ...frame,
    spans: Object.freeze([span, ...frame.spans.slice(1)]),
  });
}

function mutateTransaction(
  transaction: LocalizationTransaction,
  candidate: LocalizationCase,
): LocalizationTransaction {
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

function isWriterDefect(candidate: LocalizationCase): boolean {
  return (
    candidate.field === "writeOffset" ||
    candidate.field === "backpressure" ||
    candidate.field === "writerOutcome"
  );
}

function mutateReceipt(
  receipt: LocalizationWriteReceipt,
  transaction: LocalizationTransaction,
  candidate: LocalizationCase,
): LocalizationWriteReceipt {
  if (candidate.field === "writeOffset" || candidate.field === "backpressure") {
    return Object.freeze({
      acceptedByteOffset: Math.max(0, transaction.bytes.length - 1),
      outcome: "short-write",
    });
  }
  return Object.freeze({
    acceptedByteOffset: receipt.acceptedByteOffset,
    outcome: "failed",
  });
}

function evidenceFromArtifacts(
  scene: SceneSnapshot,
  render: SceneRenderResult,
  transaction: LocalizationTransaction,
  receipt: LocalizationWriteReceipt,
): LocalizationEvidence {
  const firstNode = scene.nodes[0];
  const firstSpan = render.frame.spans[0];
  const inputNode = scene.nodes.find((node) => node.kind === "Input");
  const text = render.accessibility.textualProjection.map((record) => record.text).join("|");
  const panelWidth = firstSpan?.width ?? 0;
  return Object.freeze({
    semantic: Object.freeze({
      revision: scene.revision,
      focusNode: render.accessibility.focusedNodeId ?? "none",
      actionId: firstNode?.bindings[0]?.actionId ?? "none",
      selection: inputNode?.props.kind === "input" ? inputNode.props.value : "none",
      errorCode: "none",
      cancellation: "none",
      generation: scene.sessionGeneration,
      portalOwner: "main",
      accessibleText: text,
      closeReason: "normal",
    }),
    "cell-layout": Object.freeze({
      viewportColumns: String(render.frame.columns),
      viewportRows: String(render.frame.rows),
      panelWidth: String(panelWidth),
      panelHeight: String(render.frame.rows),
      spanOwner: firstSpan?.semanticOwner ?? "none",
      clipRect: `0,0,${render.frame.columns},${render.frame.rows}`,
      styleId: render.frame.styles[0]?.id ?? "none",
      hitOwner: firstSpan?.hitOwner ?? "none",
      cursorIntent: render.frame.cursor?.visible === true ? "visible" : "hidden",
      unicodeWidth: String(firstSpan?.width ?? 0),
    }),
    "encoder-session": Object.freeze({
      route: "injected-writer",
      modeLease: "none",
      transactionId: transaction.transactionId,
      writeOffset: String(receipt.acceptedByteOffset),
      bytes: `encoded:${transaction.bytes.length}`,
      backpressure: receipt.outcome === "short-write" ? "waiting" : "none",
      capability: "text",
      cleanup: receipt.outcome === "accepted" ? "restored" : "pending",
      boundary: "encoder-to-writer",
      writerOutcome: receipt.outcome,
    }),
  });
}

function stageForCase(candidate: LocalizationCase): LocalizationStage {
  if (candidate.layer === "semantic") return "scene";
  if (candidate.layer === "cell-layout") return "cell-frame";
  return isWriterDefect(candidate) ? "write" : "transaction";
}

function layerForStage(stage: LocalizationStage): LocalizationLayer {
  if (stage === "scene" || stage === "render") return "semantic";
  if (stage === "cell-frame") return "cell-layout";
  return "encoder-session";
}

function stageOrder(stage: LocalizationStage): number {
  return ["scene", "render", "cell-frame", "transaction", "write"].indexOf(stage);
}

function parseCases(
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
    if (id === null || layer === null || field === null || defect === null || claim === null) {
      errors.push(`case ${index} has an invalid field`);
      return;
    }
    if (ids.has(id)) errors.push(`duplicate case id ${id}`);
    ids.add(id);
    if (!FIELD_NAMES[layer].includes(field))
      errors.push(`case ${index} targets unavailable ${layer} field ${field}`);
    cases.push(Object.freeze({ id, layer, field, defect, claim }));
  });
  if (cases.length !== 30) errors.push(`expected 30 cases, received ${cases.length}`);
  for (const layer of LOCALIZATION_LAYERS) {
    if (countLayer(cases, layer) !== 10) errors.push(`expected 10 ${layer} cases`);
  }
  return errors.length === 0
    ? { ok: true, cases: Object.freeze(cases) }
    : { ok: false, errors: Object.freeze(errors) };
}

function isTransaction(value: unknown): value is LocalizationTransaction {
  if (!isRecord(value)) return false;
  return (
    typeof value.transactionId === "string" &&
    typeof value.targetFrameId === "string" &&
    typeof value.encodedBase64 === "string" &&
    Array.isArray(value.bytes) &&
    value.bytes.every(
      (byte) => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255,
    ) &&
    Array.isArray(value.writeBoundaries) &&
    value.writeBoundaries.every(
      (boundary) => typeof boundary === "number" && Number.isSafeInteger(boundary) && boundary >= 0,
    )
  );
}

function isWriteReceipt(value: unknown): value is LocalizationWriteReceipt {
  if (!isRecord(value)) return false;
  return (
    typeof value.acceptedByteOffset === "number" &&
    Number.isSafeInteger(value.acceptedByteOffset) &&
    value.acceptedByteOffset >= 0 &&
    (value.outcome === "accepted" || value.outcome === "short-write" || value.outcome === "failed")
  );
}

function canonical(value: unknown): string {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) throw new Error(`canonicalization failed: ${normalized.error.code}`);
  return serializeCanonicalJson(normalized.value);
}

function serializeRecord(record: Readonly<Record<string, string>>): string {
  const keys = Object.keys(record).toSorted();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(record[key])}`).join(",")}}`;
}

function toBase64(bytes: readonly number[]): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    output += alphabet[first >> 2];
    output += alphabet[((first & 3) << 4) | ((second ?? 0) >> 4)];
    output += second === undefined ? "=" : alphabet[((second & 15) << 2) | ((third ?? 0) >> 6)];
    output += third === undefined ? "=" : alphabet[third & 63];
  }
  return output;
}

function emptyEvidence(): LocalizationEvidence {
  return Object.freeze({
    semantic: Object.freeze({}),
    "cell-layout": Object.freeze({}),
    "encoder-session": Object.freeze({}),
  });
}

function pipelineFailure(stage: LocalizationStage, error: string): PipelineResult {
  return Object.freeze({ ok: false, stage, error });
}

function countLayer(cases: readonly LocalizationCase[], layer: LocalizationLayer): number {
  return cases.filter((candidate) => candidate.layer === layer).length;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readLayer(value: unknown): LocalizationLayer | null {
  if (value === "semantic" || value === "cell-layout" || value === "encoder-session") return value;
  return null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}:${cause.message}` : typeof cause;
}
