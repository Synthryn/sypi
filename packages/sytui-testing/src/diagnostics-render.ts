import { serializeCanonicalJson, type JsonObject, type JsonValue } from "@sytui/spec";
import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { diagnosticContext, hashJson, isJsonObject, parseUint64 } from "./diagnostics-shared.ts";
import { PRIVACY_LIMITS, redactText } from "./privacy.ts";
import type { ScenarioRunnerResult } from "./types.ts";
import type { ComponentTestOutput } from "./component-renderer-types.ts";

export const RENDER_DIAGNOSTIC_SCHEMA = "sytui.render-diagnostic:0.1" as const;

const MAX_SUMMARY_ENTRIES = 1_024;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const ROLE_NAMES = Object.freeze([
  "application",
  "alert",
  "button",
  "checkbox",
  "chart",
  "cell",
  "columnheader",
  "combobox",
  "dialog",
  "document",
  "form",
  "grid",
  "heading",
  "link",
  "listbox",
  "list",
  "listitem",
  "log",
  "menu",
  "menuitem",
  "option",
  "progressbar",
  "radio",
  "region",
  "row",
  "separator",
  "status",
  "switch",
  "tab",
  "tablist",
  "tabpanel",
  "textbox",
  "toolbar",
  "tree",
  "treeitem",
] as const);
const TRACE_KINDS = Object.freeze([
  "action",
  "capability",
  "keyboard",
  "lifecycle",
  "pointer",
] as const);
const LAYERS = Object.freeze(["chrome", "content", "modal", "popover", "system"] as const);
const LAYOUT_DIAGNOSTICS = Object.freeze(["LAYOUT_CLAMPED", "LAYOUT_PERCENTAGE_AUTO"] as const);
const STYLE_LABELS = new Set<string>([
  "adaptive",
  "ansi16",
  "ansi256",
  "dark",
  "light",
  "monochrome",
  "truecolor",
]);

export interface RenderDiagnosticMetrics extends JsonObject {
  readonly totalMs: number;
  readonly stages: Readonly<{
    readonly admission: number;
    readonly composition: number;
    readonly interaction: number;
    readonly layout: number;
    readonly unicode: number;
  }>;
}

export interface RenderDiagnosticOptions {
  /** Explicit metrics replace the render result's opt-in metrics. */
  readonly metrics?: RenderDiagnosticMetrics | null;
}

export interface RenderDiagnosticViewport extends JsonObject {
  readonly columns: number;
  readonly rows: number;
}

export interface RenderDiagnosticRevisions extends JsonObject {
  readonly accessibilityRevision: string;
  readonly frameId: string;
  readonly frameRevision: string;
  readonly sceneRevision: string;
  readonly semanticRevision: string;
  readonly sessionGeneration: string;
}

export interface RenderDiagnosticHashes extends JsonObject {
  readonly accessibility: string;
  readonly frame: string;
  readonly interaction: string;
  readonly layout: string;
  readonly scene: string;
  readonly semantic: string;
  readonly style: string;
}

export interface RenderDiagnosticSemanticSummary extends JsonObject {
  readonly focused: boolean;
  readonly nodeCount: number;
  readonly roleCounts: Readonly<Record<string, number>>;
  readonly selectedCount: number;
  readonly traceCount: number;
  readonly traceKinds: Readonly<Record<string, number>>;
}

export interface RenderDiagnosticAccessibilitySummary extends JsonObject {
  readonly focused: boolean;
  readonly liveUpdateCount: number;
  readonly nodeCount: number;
  readonly roleCounts: Readonly<Record<string, number>>;
  readonly textualProjectionCount: number;
}

export interface RenderDiagnosticLayoutSummary extends JsonObject {
  readonly activeConditionCount: number;
  readonly clippedCount: number;
  readonly diagnosticCounts: Readonly<Record<string, number>>;
  readonly maxColumn: number;
  readonly maxRow: number;
  readonly overlayCount: number;
  readonly placementCount: number;
  readonly visibleCount: number;
}

export interface RenderDiagnosticStyleSummary extends JsonObject {
  readonly ascii: boolean;
  readonly colorDepth: string;
  readonly colorScheme: string;
  readonly glyphCount: number;
  readonly noColor: boolean;
  readonly recipeCount: number;
  readonly styleCount: number;
  readonly tokenCount: number;
}

export interface RenderDiagnosticFocusSummary extends JsonObject {
  readonly focused: boolean;
  readonly focusOrderCount: number;
  readonly focusScopeCount: number;
  readonly modalScopeCount: number;
  readonly selectedCount: number;
}

export interface RenderDiagnosticInteractionSummary extends JsonObject {
  readonly bindingCount: number;
  readonly commandTargetCount: number;
  readonly disabledTargetCount: number;
  readonly focusableTargetCount: number;
  readonly hitRegionCount: number;
  readonly layerCounts: Readonly<Record<string, number>>;
  readonly parentCount: number;
  readonly pointerEnabledRegionCount: number;
  readonly targetCount: number;
  readonly visibleHitRegionCount: number;
}

export interface RenderDiagnostic {
  readonly schema: typeof RENDER_DIAGNOSTIC_SCHEMA;
  readonly redacted: true;
  readonly viewport: RenderDiagnosticViewport;
  readonly revisions: RenderDiagnosticRevisions;
  readonly hashes: RenderDiagnosticHashes;
  readonly semantic: RenderDiagnosticSemanticSummary;
  readonly accessibility: RenderDiagnosticAccessibilitySummary;
  readonly layout: RenderDiagnosticLayoutSummary;
  readonly style: RenderDiagnosticStyleSummary;
  readonly focus: RenderDiagnosticFocusSummary;
  readonly interaction: RenderDiagnosticInteractionSummary;
  readonly metrics?: RenderDiagnosticMetrics;
  readonly artifactHash: string;
}

/**
 * Build a bounded, redaction-first view of one component-test render.  The
 * artifact intentionally contains counts and hashes, never cell, span, or
 * authored text payloads.
 */
export function createRenderDiagnostic(
  output: ComponentTestOutput,
  options: RenderDiagnosticOptions = {},
): RenderDiagnostic {
  const viewport = viewportFor(output);
  const semantic = semanticSummary(output);
  const accessibility = accessibilitySummary(output);
  const layout = layoutSummary(output);
  const style = styleSummary(output);
  const focus = focusSummary(output);
  const interaction = interactionSummary(output);
  const revisions = revisionsFor(output);
  const hashes: RenderDiagnosticHashes = Object.freeze({
    accessibility: hashJson(accessibility),
    frame: output.frame.frameHash,
    interaction: hashJson(interaction),
    layout: hashJson(layout),
    scene: hashJson(sceneSummary(output)),
    semantic: hashJson(semantic),
    style: hashJson(style),
  });
  const metrics = metricsFor(output, options);
  const artifactWithoutHash = {
    accessibility,
    focus,
    hashes,
    interaction,
    layout,
    ...(metrics === undefined ? {} : { metrics }),
    redacted: true as const,
    revisions,
    schema: RENDER_DIAGNOSTIC_SCHEMA,
    semantic,
    style,
    viewport,
  } satisfies JsonObject;
  return Object.freeze({
    ...artifactWithoutHash,
    artifactHash: hashJson(artifactWithoutHash),
  });
}

/** Serialize a render diagnostic using the repository's canonical JSON form. */
export function serializeRenderDiagnostic(
  input: unknown,
  options: RenderDiagnosticOptions = {},
): ScenarioRunnerResult<string> {
  try {
    if (!isComponentTestOutput(input)) return invalidRenderDiagnostic();
    const artifact = createRenderDiagnostic(input, options);
    return scenarioSuccess(serializeCanonicalJson(canonicalArtifact(artifact)));
  } catch (cause: unknown) {
    return scenarioFailure(
      "SYTUI_DIAGNOSTIC_INVALID",
      "invalid-input",
      ["a complete ComponentTestOutput render"],
      ["render diagnostic input is malformed or unreadable"],
      "serialize the current output returned by testRender",
      null,
      diagnosticContext("diagnostics.doctor", cause),
    );
  }
}

function viewportFor(output: ComponentTestOutput): RenderDiagnosticViewport {
  return Object.freeze({
    columns: boundedDimension(output.frame.columns),
    rows: boundedDimension(output.frame.rows),
  });
}

function revisionsFor(output: ComponentTestOutput): RenderDiagnosticRevisions {
  return Object.freeze({
    accessibilityRevision: output.accessibility.revision,
    frameId: output.frame.frameId,
    frameRevision: output.frame.sceneRevision,
    sceneRevision: output.scene.revision,
    semanticRevision: output.semantic.revision,
    sessionGeneration: output.scene.sessionGeneration,
  });
}

function sceneSummary(output: ComponentTestOutput): JsonObject {
  return {
    nodeCount: boundedLength(output.scene.nodes),
    rootCount: boundedLength(output.scene.roots),
    sessionGeneration: output.scene.sessionGeneration,
    surfaceCount: boundedLength(output.scene.surfaces),
    revision: output.scene.revision,
  };
}

function semanticSummary(output: ComponentTestOutput): RenderDiagnosticSemanticSummary {
  const roles = emptyCounts(ROLE_NAMES);
  forEachBounded(output.semantic.nodes, (node) => {
    if (ROLE_NAMES.includes(node.semantics.role)) roles[node.semantics.role] += 1;
  });
  const traceKinds = emptyCounts(TRACE_KINDS);
  forEachBounded(output.semantic.trace, (event) => {
    if (TRACE_KINDS.includes(event.kind)) traceKinds[event.kind] += 1;
  });
  return Object.freeze({
    focused: output.semantic.focusedNodeId !== null,
    nodeCount: boundedLength(output.semantic.nodes),
    roleCounts: freezeCounts(roles),
    selectedCount: boundedLength(output.semantic.selectedNodeIds),
    traceCount: boundedLength(output.semantic.trace),
    traceKinds: freezeCounts(traceKinds),
  });
}

function accessibilitySummary(output: ComponentTestOutput): RenderDiagnosticAccessibilitySummary {
  const roles = emptyCounts(ROLE_NAMES);
  forEachBounded(output.accessibility.nodes, (node) => {
    if (ROLE_NAMES.includes(node.role)) roles[node.role] += 1;
  });
  return Object.freeze({
    focused: output.accessibility.focusedNodeId !== null,
    liveUpdateCount: boundedLength(output.accessibility.liveUpdates),
    nodeCount: boundedLength(output.accessibility.nodes),
    roleCounts: freezeCounts(roles),
    textualProjectionCount: boundedLength(output.accessibility.textualProjection),
  });
}

function layoutSummary(output: ComponentTestOutput): RenderDiagnosticLayoutSummary {
  const diagnostics = emptyCounts(LAYOUT_DIAGNOSTICS);
  let clippedCount = 0;
  let maxColumn = 0;
  let maxRow = 0;
  let overlayCount = 0;
  let visibleCount = 0;
  forEachBounded(output.rendered.layout.placements, (placement) => {
    if (placement.clippedRect !== null) clippedCount += 1;
    if (placement.isOverlay) overlayCount += 1;
    if (placement.visible) visibleCount += 1;
    maxColumn = Math.max(maxColumn, boundedCoordinate(placement.rect.x + placement.rect.width));
    maxRow = Math.max(maxRow, boundedCoordinate(placement.rect.y + placement.rect.height));
  });
  forEachBounded(output.rendered.layout.diagnostics, (diagnostic) => {
    if (LAYOUT_DIAGNOSTICS.includes(diagnostic.code)) diagnostics[diagnostic.code] += 1;
  });
  return Object.freeze({
    activeConditionCount: boundedLength(output.rendered.layout.activeConditions),
    clippedCount,
    diagnosticCounts: freezeCounts(diagnostics),
    maxColumn,
    maxRow,
    overlayCount,
    placementCount: boundedLength(output.rendered.layout.placements),
    visibleCount,
  });
}

function styleSummary(output: ComponentTestOutput): RenderDiagnosticStyleSummary {
  const environment = output.rendered.styleEnvironment;
  const theme = output.rendered.theme;
  return Object.freeze({
    ascii: environment.ascii,
    colorDepth: safeLabel(theme.colorDepth),
    colorScheme: safeLabel(environment.colorScheme ?? theme.mode),
    glyphCount: boundedObjectEntryCount(theme.glyphs),
    noColor: theme.noColor,
    recipeCount: boundedObjectEntryCount(theme.recipes),
    styleCount: boundedLength(output.frame.styles),
    tokenCount: boundedObjectEntryCount(theme.tokens),
  });
}

function focusSummary(output: ComponentTestOutput): RenderDiagnosticFocusSummary {
  let modalScopeCount = 0;
  forEachBounded(output.interaction.focusScopes, (scope) => {
    if (scope.modal === true) modalScopeCount += 1;
  });
  return Object.freeze({
    focused: output.semantic.focusedNodeId !== null,
    focusOrderCount: boundedLength(output.interaction.focusOrder),
    focusScopeCount: boundedLength(output.interaction.focusScopes),
    modalScopeCount: Math.min(MAX_SUMMARY_ENTRIES, modalScopeCount),
    selectedCount: boundedLength(output.semantic.selectedNodeIds),
  });
}

function interactionSummary(output: ComponentTestOutput): RenderDiagnosticInteractionSummary {
  const layers = emptyCounts(LAYERS);
  let disabledTargetCount = 0;
  let focusableTargetCount = 0;
  forEachBounded(output.interaction.targets, (target) => {
    if (LAYERS.includes(target.layer)) layers[target.layer] += 1;
    if (target.disabled) disabledTargetCount += 1;
    if (target.focusable) focusableTargetCount += 1;
  });
  let pointerEnabledRegionCount = 0;
  let visibleHitRegionCount = 0;
  forEachBounded(output.interaction.hitRegions, (region) => {
    if (region.pointerEvents === "auto") pointerEnabledRegionCount += 1;
    if (region.visible) visibleHitRegionCount += 1;
  });
  return Object.freeze({
    bindingCount: boundedLength(output.interaction.bindings),
    commandTargetCount: boundedLength(output.interaction.commandTargets),
    disabledTargetCount: Math.min(MAX_SUMMARY_ENTRIES, disabledTargetCount),
    focusableTargetCount: Math.min(MAX_SUMMARY_ENTRIES, focusableTargetCount),
    hitRegionCount: boundedLength(output.interaction.hitRegions),
    layerCounts: freezeCounts(layers),
    parentCount: boundedLength(output.interaction.parents),
    pointerEnabledRegionCount: Math.min(MAX_SUMMARY_ENTRIES, pointerEnabledRegionCount),
    targetCount: boundedLength(output.interaction.targets),
    visibleHitRegionCount: Math.min(MAX_SUMMARY_ENTRIES, visibleHitRegionCount),
  });
}

function metricsFor(
  output: ComponentTestOutput,
  options: RenderDiagnosticOptions,
): RenderDiagnosticMetrics | undefined {
  const source = options.metrics === undefined ? output.rendered.metrics : options.metrics;
  if (source === undefined || source === null) return undefined;
  const values = [
    source.totalMs,
    source.stages.admission,
    source.stages.composition,
    source.stages.interaction,
    source.stages.layout,
    source.stages.unicode,
  ];
  if (values.some((value) => !Number.isFinite(value) || value < 0)) return undefined;
  return Object.freeze({
    stages: Object.freeze({
      admission: boundedMetric(source.stages.admission),
      composition: boundedMetric(source.stages.composition),
      interaction: boundedMetric(source.stages.interaction),
      layout: boundedMetric(source.stages.layout),
      unicode: boundedMetric(source.stages.unicode),
    }),
    totalMs: boundedMetric(source.totalMs),
  });
}

function emptyCounts(names: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const name of names) counts[name] = 0;
  return counts;
}

function freezeCounts(counts: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
  return Object.freeze({ ...counts });
}

function forEachBounded<Value>(values: readonly Value[], callback: (value: Value) => void): void {
  const limit = Math.min(values.length, MAX_SUMMARY_ENTRIES);
  for (let index = 0; index < limit; index += 1) {
    const value = values[index];
    if (value !== undefined) callback(value);
  }
}

function boundedLength(values: readonly unknown[]): number {
  return Math.min(values.length, MAX_SUMMARY_ENTRIES);
}

function boundedObjectEntryCount(value: unknown): number {
  if (!isJsonObject(value)) return 0;
  let count = 0;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    count += 1;
    if (count === MAX_SUMMARY_ENTRIES) return count;
  }
  return count;
}

function boundedCoordinate(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_SUMMARY_ENTRIES * MAX_SUMMARY_ENTRIES, Math.max(0, Math.ceil(value)));
}

function boundedDimension(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) return 0;
  return Math.min(PRIVACY_LIMITS.maxViewportDimension, value);
}

function boundedMetric(value: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, value));
}

function safeLabel(value: string): string {
  const redacted = redactText(value, "full");
  return STYLE_LABELS.has(redacted) ? redacted : "<redacted>";
}

function canonicalArtifact(artifact: RenderDiagnostic): JsonObject {
  return {
    accessibility: artifact.accessibility,
    artifactHash: artifact.artifactHash,
    focus: artifact.focus,
    hashes: artifact.hashes,
    interaction: artifact.interaction,
    layout: artifact.layout,
    ...(artifact.metrics === undefined ? {} : { metrics: artifact.metrics }),
    redacted: true,
    revisions: artifact.revisions,
    schema: artifact.schema,
    semantic: artifact.semantic,
    style: artifact.style,
    viewport: artifact.viewport,
  };
}

function isComponentTestOutput(value: unknown): value is ComponentTestOutput {
  if (!isJsonObject(value)) return false;
  return (
    isValidFrame(value.frame) &&
    isValidScene(value.scene) &&
    isValidSemantic(value.semantic) &&
    isValidAccessibility(value.accessibility) &&
    isValidRendered(value.rendered) &&
    isValidInteraction(value.interaction)
  );
}

function isValidFrame(value: JsonValue | undefined): boolean {
  if (!isJsonObject(value)) return false;
  return (
    typeof value.columns === "number" &&
    typeof value.rows === "number" &&
    Number.isSafeInteger(value.columns) &&
    Number.isSafeInteger(value.rows) &&
    value.columns > 0 &&
    value.rows > 0 &&
    value.columns <= PRIVACY_LIMITS.maxViewportDimension &&
    value.rows <= PRIVACY_LIMITS.maxViewportDimension &&
    isUint64(value.frameId) &&
    isUint64(value.sceneRevision) &&
    typeof value.frameHash === "string" &&
    SHA256_PATTERN.test(value.frameHash)
  );
}

function isValidScene(value: JsonValue | undefined): boolean {
  if (!isJsonObject(value)) return false;
  return (
    isUint64(value.revision) &&
    isUint64(value.sessionGeneration) &&
    Array.isArray(value.nodes) &&
    Array.isArray(value.roots) &&
    Array.isArray(value.surfaces)
  );
}

function isValidSemantic(value: JsonValue | undefined): boolean {
  if (!isJsonObject(value)) return false;
  return (
    isUint64(value.revision) &&
    Array.isArray(value.nodes) &&
    Array.isArray(value.trace) &&
    Array.isArray(value.selectedNodeIds)
  );
}

function isValidAccessibility(value: JsonValue | undefined): boolean {
  if (!isJsonObject(value)) return false;
  return (
    isUint64(value.revision) &&
    Array.isArray(value.nodes) &&
    Array.isArray(value.textualProjection) &&
    Array.isArray(value.liveUpdates)
  );
}

function isValidRendered(value: JsonValue | undefined): boolean {
  if (!isJsonObject(value)) return false;
  const layout = value.layout;
  return (
    isJsonObject(layout) &&
    Array.isArray(layout.placements) &&
    Array.isArray(layout.activeConditions) &&
    Array.isArray(layout.diagnostics) &&
    isJsonObject(value.styleEnvironment) &&
    isJsonObject(value.theme)
  );
}

function isValidInteraction(value: JsonValue | undefined): boolean {
  if (!isJsonObject(value)) return false;
  return (
    Array.isArray(value.bindings) &&
    Array.isArray(value.commandTargets) &&
    Array.isArray(value.focusOrder) &&
    Array.isArray(value.focusScopes) &&
    Array.isArray(value.hitRegions) &&
    Array.isArray(value.parents) &&
    Array.isArray(value.targets)
  );
}

function isUint64(value: unknown): value is string {
  return typeof value === "string" && parseUint64(value) !== null;
}

function invalidRenderDiagnostic(): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_DIAGNOSTIC_INVALID",
    "invalid-input",
    ["a complete ComponentTestOutput render"],
    ["render diagnostic input is malformed or unreadable"],
    "serialize the current output returned by testRender",
    null,
    diagnosticContext("diagnostics.doctor"),
  );
}
