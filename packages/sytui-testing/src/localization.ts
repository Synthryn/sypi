import {
  createMemoryHost,
  frameFromUnicode,
  renderUnicode,
  type MemoryHostResult,
  type MemoryHostState,
  type WriterFault,
  type MemoryRenderReceipt,
} from "@sytui/core";
import { createElement, type UIElement, type UIPropValue } from "@sytui/jsx";
import {
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  type JsonObject,
} from "@sytui/spec";

export type LocalizationLayer = "semantic" | "cell-layout" | "encoder-session";

export const LOCALIZATION_LAYERS: readonly LocalizationLayer[] = Object.freeze([
  "semantic",
  "cell-layout",
  "encoder-session",
]);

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

export interface LocalizationObservation {
  readonly id: string;
  readonly intendedLayer: LocalizationLayer;
  readonly firstFailureLayer: LocalizationLayer | null;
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
  readonly observations: readonly LocalizationObservation[];
  readonly counts: Readonly<Record<LocalizationLayer, number>>;
  readonly pass: boolean;
}

interface PipelineInput {
  readonly semantic: LocalizationEvidence["semantic"];
  readonly "cell-layout": LocalizationEvidence["cell-layout"];
  readonly "encoder-session": LocalizationEvidence["encoder-session"];
}

interface PipelineArtifacts {
  readonly evidence: LocalizationEvidence;
  readonly layers: Readonly<Record<LocalizationLayer, string>>;
}

type PipelineResult =
  | Readonly<{ readonly ok: true; readonly value: PipelineArtifacts }>
  | Readonly<{ readonly ok: false; readonly errors: readonly string[] }>;

const BASELINE_EVIDENCE: LocalizationEvidence = Object.freeze({
  semantic: Object.freeze({
    revision: "1",
    focusNode: "main",
    actionId: "open-command-palette",
    selection: "none",
    errorCode: "none",
    cancellation: "none",
    generation: "1",
    portalOwner: "shell",
    accessibleText: "command palette",
    closeReason: "normal",
  }),
  "cell-layout": Object.freeze({
    viewportColumns: "80",
    viewportRows: "24",
    panelWidth: "60",
    panelHeight: "20",
    spanOwner: "main",
    clipRect: "0,0,80,24",
    styleId: "surface-1",
    hitOwner: "main",
    cursorIntent: "hidden",
    unicodeWidth: "1",
  }),
  "encoder-session": Object.freeze({
    route: "direct-pty",
    modeLease: "alternate-screen",
    transactionId: "1",
    writeOffset: "0",
    bytes: "frame-at-encoder-boundary",
    backpressure: "none",
    capability: "sgr",
    cleanup: "restored",
    boundary: "encoder-to-writer",
    writerOutcome: "accepted",
  }),
});

const LOCALIZATION_FIELDS: Readonly<Record<LocalizationLayer, readonly string[]>> = Object.freeze({
  semantic: Object.freeze(Object.keys(BASELINE_EVIDENCE.semantic)),
  "cell-layout": Object.freeze(Object.keys(BASELINE_EVIDENCE["cell-layout"])),
  "encoder-session": Object.freeze(Object.keys(BASELINE_EVIDENCE["encoder-session"])),
});

export function createLocalizationBaseline(): LocalizationEvidence {
  const result = runPipeline(createPipelineInput());
  if (!result.ok) {
    throw new Error(`localization pipeline unavailable: ${result.errors.join("; ")}`);
  }
  return result.value.evidence;
}

export function serializeLocalizationEvidence(evidence: LocalizationEvidence): string {
  return LOCALIZATION_LAYERS.map(
    (layer) => `${JSON.stringify(layer)}:${serializeRecord(evidence[layer])}`,
  ).join(",");
}

export function runLocalizationSuite(input: unknown): LocalizationRun {
  const parsed = parseCases(input);
  const baselineResult = runPipeline(createPipelineInput());
  const baseline = baselineResult.ok ? baselineResult.value.evidence : emptyEvidence();
  if (!parsed.ok || !baselineResult.ok) {
    const errors = [
      ...(parsed.ok ? [] : parsed.errors),
      ...(baselineResult.ok ? [] : baselineResult.errors),
    ];
    return Object.freeze({
      fixtureValid: false,
      fixtureErrors: Object.freeze(errors),
      total: 0,
      passed: 0,
      threshold: 28,
      baseline,
      observations: Object.freeze([]),
      counts: Object.freeze({ semantic: 0, "cell-layout": 0, "encoder-session": 0 }),
      pass: false,
    });
  }

  const observations = parsed.cases.map((candidate) =>
    observeCase(candidate, baselineResult.value),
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
    observations: Object.freeze(observations),
    counts,
    pass: observations.length === 30 && passed >= 28,
  });
}

function observeCase(
  candidate: LocalizationCase,
  baseline: PipelineArtifacts,
): LocalizationObservation {
  const candidateResult = runPipeline(applyCase(createPipelineInput(), candidate));
  const changedLayers = candidateResult.ok
    ? LOCALIZATION_LAYERS.filter(
        (layer) => baseline.layers[layer] !== candidateResult.value.layers[layer],
      )
    : Object.freeze([]);
  const firstFailureLayer = changedLayers[0] ?? null;
  const intendedIndex = LOCALIZATION_LAYERS.indexOf(candidate.layer);
  const firstIndex =
    firstFailureLayer === null ? -1 : LOCALIZATION_LAYERS.indexOf(firstFailureLayer);
  const unrelatedGoldenChurn =
    !candidateResult.ok || firstIndex < intendedIndex || changedLayers.length === 0;
  return Object.freeze({
    id: candidate.id,
    intendedLayer: candidate.layer,
    firstFailureLayer,
    changedLayers: Object.freeze(changedLayers),
    unrelatedGoldenChurn,
    pass: candidateResult.ok && firstFailureLayer === candidate.layer && !unrelatedGoldenChurn,
  });
}

function createPipelineInput(): PipelineInput {
  return Object.freeze({
    semantic: Object.freeze({ ...BASELINE_EVIDENCE.semantic }),
    "cell-layout": Object.freeze({ ...BASELINE_EVIDENCE["cell-layout"] }),
    "encoder-session": Object.freeze({ ...BASELINE_EVIDENCE["encoder-session"] }),
  });
}

function applyCase(input: PipelineInput, candidate: LocalizationCase): PipelineInput {
  const result = {
    semantic: { ...input.semantic },
    "cell-layout": { ...input["cell-layout"] },
    "encoder-session": { ...input["encoder-session"] },
  };
  const target = result[candidate.layer];
  if (Object.prototype.hasOwnProperty.call(target, candidate.field)) {
    target[candidate.field] = alternateValue(candidate.layer, candidate.field);
  }
  return Object.freeze({
    semantic: Object.freeze(result.semantic),
    "cell-layout": Object.freeze(result["cell-layout"]),
    "encoder-session": Object.freeze(result["encoder-session"]),
  });
}

function alternateValue(layer: LocalizationLayer, field: string): string {
  if (layer === "semantic") {
    const values: Readonly<Record<string, string>> = {
      revision: "2",
      focusNode: "input",
      actionId: "2",
      selection: "selected",
      errorCode: "SYTUI_TEST_ERROR",
      cancellation: "cancelled",
      generation: "2",
      portalOwner: "overlay",
      accessibleText: "updated command palette",
      closeReason: "cancelled",
    };
    return values[field] ?? "changed";
  }
  if (layer === "cell-layout") {
    const values: Readonly<Record<string, string>> = {
      viewportColumns: "72",
      viewportRows: "20",
      panelWidth: "40",
      panelHeight: "12",
      spanOwner: "secondary",
      clipRect: "1,1,40,12",
      styleId: "surface-2",
      hitOwner: "secondary",
      cursorIntent: "visible",
      unicodeWidth: "2",
    };
    return values[field] ?? "changed";
  }
  const values: Readonly<Record<string, string>> = {
    route: "fallback-pty",
    modeLease: "main-screen",
    transactionId: "2",
    writeOffset: "1",
    bytes: "frame-at-writer",
    backpressure: "waiting",
    capability: "sgr-mouse",
    cleanup: "cancelled",
    boundary: "writer-to-terminal",
    writerOutcome: "failed",
  };
  return values[field] ?? "changed";
}

function runPipeline(input: PipelineInput): PipelineResult {
  try {
    const authored = createAuthoredTree(input.semantic);
    const scene = sceneFromAuthoredTree(authored, input.semantic);
    const host = createMemoryHost(1n, {
      viewport: {
        columns: boundedDimension(input["cell-layout"].viewportColumns, 80),
        rows: boundedDimension(input["cell-layout"].viewportRows, 24),
      },
      faults: writerFaults(input["encoder-session"]),
    });
    const opened = host.open();
    if (!opened.ok) return pipelineFailure("host.open", opened);
    const committed = host.replaceScene(scene);
    if (!committed.ok) return pipelineFailure("host.replace-scene", committed);
    const frame = renderFrame(input, scene);
    if (!frame.ok) return pipelineFailure("frame.compose", frame);
    const rendered = driveHost(host);
    const closed = host.close(
      input["encoder-session"].cleanup === "cancelled" ? "cancelled" : "normal",
    );
    if (!closed.ok) return pipelineFailure("host.close", closed);
    return pipelineSuccess(input, frame.value, host.state, rendered, closed.value);
  } catch (cause: unknown) {
    return Object.freeze({
      ok: false,
      errors: Object.freeze([describeFailure("pipeline", cause)]),
    });
  }
}

function createAuthoredTree(semantic: LocalizationEvidence["semantic"]): UIElement {
  const label = semantic.portalOwner === "shell" ? "command palette" : "overlay palette";
  return createElement("view", { label }, [
    createElement("text", { text: semantic.accessibleText, selectable: true }),
    createElement("input", {
      value: semantic.selection,
      placeholder: semantic.focusNode,
      multiline: false,
    }),
  ]);
}

function sceneFromAuthoredTree(
  root: UIElement,
  semantic: LocalizationEvidence["semantic"],
): JsonObject {
  const elements: UIElement[] = [];
  const visit = (element: UIElement): void => {
    elements.push(element);
    for (const child of element.children) visit(child);
  };
  visit(root);
  const nodes = elements.map((element, index) => {
    const id = String(index + 1);
    const children = element.children.map((child) => String(elements.indexOf(child) + 1));
    return sceneNode(element, id, children, semantic, index === 0);
  });
  return {
    spec: { contractId: "sytui.core", revision: "0.2" },
    sessionGeneration: "1",
    baseRevision: null,
    revision: semantic.revision,
    surfaces: [
      { id: "1", kind: "fullscreen", columns: 80, rows: 24, ownership: "entire-viewport" },
    ],
    roots: [{ surfaceId: "1", nodeId: "1" }],
    nodes,
  };
}

function sceneNode(
  element: UIElement,
  id: string,
  children: readonly string[],
  semantic: LocalizationEvidence["semantic"],
  isRoot: boolean,
): JsonObject {
  const kind = primitiveKind(element.kind);
  const props = primitiveProps(element);
  const text = readProp(element.props, "text") ?? readProp(element.props, "value") ?? "";
  const label = stringProp(readProp(element.props, "label"), semantic.accessibleText);
  return {
    id,
    kind,
    children,
    props,
    style: {
      layout: {
        direction: "column",
        width: { kind: "auto" },
        height: { kind: "auto" },
        gap: 0,
        padding: 0,
        overflow: "clip",
      },
      paint: { foreground: "text", background: "canvas", emphasis: [] },
      interaction: {
        disabled: false,
        focusable: element.kind === "input",
        pointerEvents: "auto",
      },
    },
    semantics: {
      role: element.kind === "input" ? "textbox" : isRoot ? "region" : "heading",
      name: label,
      description: `${semantic.errorCode}:${semantic.generation}`,
      value: stringProp(text, ""),
      state: {
        checked: null,
        disabled: false,
        expanded: null,
        selected: semantic.selection !== "none",
      },
      relationships: [],
      live: semantic.cancellation === "cancelled" ? "assertive" : "off",
      sensitive: false,
    },
    bindings: isRoot
      ? [
          {
            actionId: semantic.actionId === "open-command-palette" ? "1" : "2",
            commandId: "open-command-palette",
            title: semantic.closeReason,
            disabled: false,
            keyboardRoutes: [{ keys: ["enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ]
      : [],
    portalTarget: null,
  };
}

function primitiveKind(kind: UIElement["kind"]): string {
  const names: Readonly<Record<UIElement["kind"], string>> = {
    "custom-surface": "CustomSurface",
    fragment: "View",
    input: "Input",
    overlay: "Overlay",
    portal: "Portal",
    "scroll-area": "ScrollArea",
    text: "Text",
    view: "View",
  };
  return names[kind];
}

function primitiveProps(element: UIElement): JsonObject {
  switch (element.kind) {
    case "custom-surface":
      return {
        kind: "custom-surface",
        protocol: stringProp(readProp(element.props, "protocol"), "sytui.custom-surface/0.1"),
        alt: stringProp(readProp(element.props, "alt"), "custom surface"),
      };
    case "input":
      return {
        kind: "input",
        value: stringProp(readProp(element.props, "value"), ""),
        placeholder: stringProp(readProp(element.props, "placeholder"), ""),
        multiline: readProp(element.props, "multiline") === true,
      };
    case "overlay":
      return { kind: "overlay", layer: stringProp(readProp(element.props, "layer"), "popover") };
    case "portal":
      return { kind: "portal" };
    case "scroll-area":
      return {
        kind: "scroll-area",
        offsetColumn: numberProp(element.props, "offsetColumn"),
        offsetRow: numberProp(element.props, "offsetRow"),
      };
    case "text":
      return {
        kind: "text",
        text: stringProp(readProp(element.props, "text"), ""),
        selectable: readProp(element.props, "selectable") === true,
      };
    case "view":
      return { kind: "view", label: stringProp(readProp(element.props, "label"), "") };
    case "fragment":
      return { kind: "view", label: null };
  }
}

function renderFrame(input: PipelineInput, scene: JsonObject): ReturnType<typeof frameFromUnicode> {
  const columns = boundedDimension(input["cell-layout"].viewportColumns, 80);
  const rows = boundedDimension(input["cell-layout"].viewportRows, 24);
  const unicode = renderUnicode({
    text: input.semantic.accessibleText,
    columns,
    rows,
    profile:
      input["cell-layout"].unicodeWidth === "2"
        ? "sytui-unicode-17-cjk-wide-v1"
        : "sytui-unicode-17-narrow-v1",
    semanticOwner: input["cell-layout"].spanOwner,
    hitOwner: input["cell-layout"].hitOwner,
  });
  if (!unicode.ok) return unicode;
  const panelWidth = boundedDimension(input["cell-layout"].panelWidth, columns);
  const panelHeight = boundedDimension(input["cell-layout"].panelHeight, rows);
  const cursorVisible = input["cell-layout"].cursorIntent === "visible";
  const cursorShape = input["cell-layout"].clipRect === "0,0,80,24" ? "block" : "underline";
  return frameFromUnicode({
    frameId: "1",
    sceneRevision: jsonString(scene.revision, "1"),
    columns,
    rows,
    unicodeProfileHash: unicode.value.profile.hash,
    themeProfileHash: sha256Text(`sytui-localization-theme:${input["cell-layout"].styleId}`),
    cursor: {
      column: Math.min(panelWidth - 1, columns - 1),
      row: Math.min(panelHeight - 1, rows - 1),
      visible: cursorVisible,
      shape: cursorShape,
    },
    styles: [
      {
        id: input["cell-layout"].styleId,
        foreground: input["cell-layout"].styleId === "surface-1" ? "text" : "accent",
        background: "canvas",
        attributes: [],
      },
    ],
    spans: unicode.value.spans,
  });
}

function writerFaults(session: LocalizationEvidence["encoder-session"]): readonly WriterFault[] {
  if (session.writerOutcome === "failed") return [{ kind: "failure", offset: 0 }];
  if (session.backpressure === "waiting") return [{ kind: "backpressure", offset: 0 }];
  if (
    session.transactionId === "2" ||
    session.writeOffset === "1" ||
    session.bytes === "frame-at-writer"
  ) {
    return [{ kind: "short-write", offset: 0, acceptedBytes: 1 }];
  }
  return [];
}

function driveHost(
  host: ReturnType<typeof createMemoryHost>,
): MemoryHostResult<MemoryRenderReceipt> {
  const first = host.render();
  if (!first.ok || first.value.status !== "pending") return first;
  return host.drain();
}

function pipelineSuccess(
  input: PipelineInput,
  frame: Extract<ReturnType<typeof frameFromUnicode>, { readonly ok: true }>["value"],
  state: MemoryHostState,
  rendered: MemoryHostResult<MemoryRenderReceipt>,
  closed: { readonly alreadyClosed: boolean; readonly reason: "cancelled" | "failure" | "normal" },
): PipelineResult {
  const semantic = state.committed?.canonicalJson;
  if (semantic === undefined) {
    return { ok: false, errors: Object.freeze(["host.commit: committed scene is unavailable"]) };
  }
  const cellLayout = canonicalJson(frame);
  const encoder = canonicalJson({
    route: input["encoder-session"].route,
    modeLease: input["encoder-session"].modeLease,
    transactionId: rendered.ok ? (rendered.value.transaction?.transactionId ?? "0") : "0",
    writeOffset: String(state.writer.acceptedByteOffset),
    bytes: state.terminal.text,
    backpressure: String(
      state.writer.waitingForDrain ||
        state.writer.trace.some((entry) => entry.status === "backpressured"),
    ),
    capability: input["encoder-session"].capability,
    cleanup: closed.reason,
    boundary: input["encoder-session"].boundary,
    writerOutcome: rendered.ok ? rendered.value.status : state.writer.state,
    transaction: rendered.ok ? rendered.value.transaction : null,
    writerTrace: state.writer.trace,
    hostPhase: state.phase,
  });
  return {
    ok: true,
    value: {
      evidence: evidenceFromArtifacts(input, state, rendered, closed),
      layers: Object.freeze({ semantic, "cell-layout": cellLayout, "encoder-session": encoder }),
    },
  };
}

function evidenceFromArtifacts(
  input: PipelineInput,
  state: MemoryHostState,
  rendered: MemoryHostResult<MemoryRenderReceipt>,
  closed: { readonly alreadyClosed: boolean; readonly reason: "cancelled" | "failure" | "normal" },
): LocalizationEvidence {
  const transaction = rendered.ok ? rendered.value.transaction : null;
  return Object.freeze({
    semantic: Object.freeze({ ...input.semantic }),
    "cell-layout": Object.freeze({ ...input["cell-layout"] }),
    "encoder-session": Object.freeze({
      ...input["encoder-session"],
      transactionId: transaction?.transactionId ?? input["encoder-session"].transactionId,
      writeOffset: String(state.writer.acceptedByteOffset),
      bytes: state.terminal.text.length === 0 ? "frame-at-encoder-boundary" : state.terminal.text,
      cleanup: closed.reason === "normal" ? "restored" : closed.reason,
      writerOutcome: rendered.ok ? rendered.value.status : state.writer.state,
    }),
  });
}

function pipelineFailure(
  operation: string,
  result: MemoryHostResult<unknown> | ReturnType<typeof frameFromUnicode>,
): PipelineResult {
  if (result.ok) return { ok: false, errors: Object.freeze([`${operation}: unexpected success`]) };
  return { ok: false, errors: Object.freeze([`${operation}: ${result.error.code}`]) };
}

function canonicalJson(value: unknown): string {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) throw new Error(`canonicalization failed: ${normalized.error.code}`);
  return serializeCanonicalJson(normalized.value);
}

function boundedDimension(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 80 ? parsed : fallback;
}

function stringProp(value: UIPropValue | undefined, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function jsonString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function readProp(
  props: Readonly<Record<string, UIPropValue>>,
  key: string,
): UIPropValue | undefined {
  return props[key];
}

function numberProp(props: Readonly<Record<string, UIPropValue>>, key: string): number {
  const value = readProp(props, key);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function emptyEvidence(): LocalizationEvidence {
  return Object.freeze({
    semantic: Object.freeze({}),
    "cell-layout": Object.freeze({}),
    "encoder-session": Object.freeze({}),
  });
}

function serializeRecord(record: Readonly<Record<string, string>>): string {
  const keys = Object.keys(record).toSorted();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(record[key])}`).join(",")}}`;
}

function countLayer(cases: readonly LocalizationCase[], layer: LocalizationLayer): number {
  return cases.filter((candidate) => candidate.layer === layer).length;
}

function parseCases(
  input: unknown,
):
  | { readonly ok: true; readonly cases: readonly LocalizationCase[] }
  | { readonly ok: false; readonly errors: readonly string[] } {
  if (!Array.isArray(input)) return { ok: false, errors: ["fixture is not an array"] };
  const errors: string[] = [];
  const ids: string[] = [];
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
    if (!LOCALIZATION_FIELDS[layer].includes(field)) {
      errors.push(`case ${index} targets unavailable ${layer} field ${field}`);
      return;
    }
    if (ids.includes(id)) errors.push(`duplicate case id ${id}`);
    ids.push(id);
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

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readLayer(value: unknown): LocalizationLayer | null {
  if (value === "semantic" || value === "cell-layout" || value === "encoder-session") {
    return value;
  }
  return null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeFailure(operation: string, cause: unknown): string {
  if (cause instanceof Error) return `${operation}: ${cause.name}`;
  return `${operation}: ${typeof cause}`;
}
