import {
  accessibility,
  createAccessibilitySnapshot,
  fixed,
  segmentUnicode,
  solveLayout,
  type AccessibilitySourceNode,
  type AccessibilityView,
  type LayoutRect,
} from "@sytui/core";
import type { AccessibilitySnapshot, ContractResult, SemanticState } from "@sytui/spec";

const MAX_PRIMITIVES = 256;
const MAX_ITEMS = 1024;
const MAX_LINES = 4096;
const MAX_TEXT = 65_536;

export type ResponsivePrimitiveKind =
  | "sidebar"
  | "navbar"
  | "panel"
  | "dialog"
  | "table"
  | "chart"
  | "tabs"
  | "list"
  | "editor";

export type ResponsivePrimitiveVariant =
  | "sidebar"
  | "drawer"
  | "navbar"
  | "command-strip"
  | "panel"
  | "stacked-panel"
  | "dialog"
  | "sheet"
  | "table"
  | "records"
  | "chart"
  | "summary"
  | "tabs"
  | "scroll-tabs"
  | "list"
  | "editor"
  | "linear-editor";

export type ResponsiveMotion = "full" | "reduced" | "none";

export interface ResponsiveProfile {
  readonly accessible?: boolean;
  readonly ascii?: boolean;
  readonly noColor?: boolean;
  readonly highContrast?: boolean;
  readonly motion?: ResponsiveMotion;
}

export interface ResponsiveItem {
  readonly id: bigint;
  readonly label: string;
  readonly value?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
}

export interface ResponsiveColumn {
  readonly id: string;
  readonly label: string;
}

export interface ResponsivePrimitiveInput {
  readonly id: bigint;
  readonly kind: ResponsivePrimitiveKind;
  readonly label: string;
  readonly description?: string;
  readonly value?: string;
  readonly text?: string;
  readonly content?: readonly string[];
  readonly items?: readonly ResponsiveItem[];
  readonly columns?: readonly ResponsiveColumn[];
  readonly rows?: readonly (readonly string[])[];
  readonly points?: readonly number[];
  readonly selectedIndex?: number;
  readonly disabled?: boolean;
  readonly sensitive?: boolean;
}

export interface ResponsiveSurfaceInput {
  readonly sessionGeneration: bigint;
  readonly revision: bigint;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly primitives: readonly ResponsivePrimitiveInput[];
  readonly focusedId?: bigint | null;
  readonly profile?: ResponsiveProfile;
}

export interface ResponsiveTextRecord {
  readonly nodeId: string;
  readonly order: number;
  readonly text: string;
}

export interface ResponsivePrimitiveResult {
  readonly id: string;
  readonly kind: ResponsivePrimitiveKind;
  readonly variant: ResponsivePrimitiveVariant;
  readonly rect: LayoutRect;
  readonly lines: readonly string[];
  readonly records: readonly ResponsiveTextRecord[];
}

export interface ResponsiveSurfaceResult {
  readonly kind: "responsive-surface";
  readonly revision: string;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly profile: Required<ResponsiveProfile>;
  readonly primitives: readonly ResponsivePrimitiveResult[];
  readonly lines: readonly string[];
  readonly textualProjection: readonly ResponsiveTextRecord[];
  readonly accessibility: AccessibilitySnapshot;
  readonly accessibilityView: AccessibilityView;
  readonly semanticHash: string;
}

export function renderResponsiveSurface(
  input: ResponsiveSurfaceInput,
): ContractResult<ResponsiveSurfaceResult> {
  try {
    validateSurfaceInput(input);
    const profile = normalizeProfile(input.profile);
    const rendered = input.primitives.map((primitive) =>
      renderPrimitive(primitive, input.viewport.columns, profile),
    );
    const layout = solveResponsiveLayout(input, rendered);
    if (!layout.ok) return layout;
    const records: ResponsiveTextRecord[] = [];
    const results = rendered.map((entry) => {
      const id = uint64(entry.primitive.id, "primitive ID");
      const rect =
        layout.value.placements.find((placement) => placement.id === layoutId(id))?.rect ??
        emptyRect();
      const start = records.length;
      records.push(...entry.records.map((record) => ({ ...record, order: start + record.order })));
      return Object.freeze({
        id,
        kind: entry.primitive.kind,
        variant: entry.variant,
        rect: Object.freeze(rect),
        lines: Object.freeze(entry.lines),
        records: Object.freeze(entry.records),
      });
    });
    const sourceNodes = rendered.map((entry) => sourceNode(entry, input.focusedId));
    const accessibilityResult = createAccessibilitySnapshot({
      sessionGeneration: input.sessionGeneration,
      revision: input.revision,
      focusedNodeId: input.focusedId ?? sourceNodes[0]?.id ?? null,
      nodes: sourceNodes,
    });
    if (!accessibilityResult.ok) return accessibilityResult;
    const accessibilityViewResult = accessibility.openView(accessibilityResult.value, {
      includeDescriptions: true,
    });
    if (!accessibilityViewResult.ok) return accessibilityViewResult;
    const visualLines = results
      .flatMap((entry) => entry.lines)
      .map((line) => fitLine(line, input.viewport.columns));
    const lines = profile.accessible ? accessibilityViewResult.value.lines : visualLines;
    const result = Object.freeze({
      kind: "responsive-surface" as const,
      revision: String(input.revision),
      viewport: Object.freeze({ ...input.viewport }),
      profile,
      primitives: Object.freeze(results),
      lines: Object.freeze(lines.slice(0, MAX_LINES)),
      textualProjection: Object.freeze(records),
      accessibility: accessibilityResult.value,
      accessibilityView: accessibilityViewResult.value,
      semanticHash: layout.value.semanticHash,
    });
    return { ok: true, value: result };
  } catch (cause: unknown) {
    return primitiveFailure(cause);
  }
}

export function responsiveVariant(
  kind: ResponsivePrimitiveKind,
  columns: number,
): ResponsivePrimitiveVariant {
  const narrow = columns < 40;
  switch (kind) {
    case "sidebar":
      return narrow ? "drawer" : "sidebar";
    case "navbar":
      return narrow ? "command-strip" : "navbar";
    case "panel":
      return narrow ? "stacked-panel" : "panel";
    case "dialog":
      return narrow ? "sheet" : "dialog";
    case "table":
      return narrow ? "records" : "table";
    case "chart":
      return narrow ? "summary" : "chart";
    case "tabs":
      return narrow ? "scroll-tabs" : "tabs";
    case "list":
      return "list";
    case "editor":
      return narrow ? "linear-editor" : "editor";
  }
}

interface RenderedPrimitive {
  readonly primitive: ResponsivePrimitiveInput;
  readonly variant: ResponsivePrimitiveVariant;
  readonly lines: readonly string[];
  readonly records: readonly ResponsiveTextRecord[];
}

function renderPrimitive(
  primitive: ResponsivePrimitiveInput,
  columns: number,
  profile: Required<ResponsiveProfile>,
): RenderedPrimitive {
  const variant = responsiveVariant(primitive.kind, columns);
  const context: RenderContext = { columns, profile, selectedIndex: primitive.selectedIndex ?? 0 };
  const lines = renderLines(primitive, variant, context);
  const records = lines.map((line, order) =>
    Object.freeze({
      nodeId: uint64(primitive.id, "primitive ID"),
      order,
      text: fitLine(line, columns),
    }),
  );
  return Object.freeze({
    primitive,
    variant,
    lines: Object.freeze(lines),
    records: Object.freeze(records),
  });
}

interface RenderContext {
  readonly columns: number;
  readonly profile: Required<ResponsiveProfile>;
  readonly selectedIndex: number;
}

function renderLines(
  primitive: ResponsivePrimitiveInput,
  variant: ResponsivePrimitiveVariant,
  context: RenderContext,
): readonly string[] {
  const header = `${focusMarker(primitive, context)}${primitive.label}`;
  const items = primitive.items ?? [];
  switch (primitive.kind) {
    case "sidebar":
      return [
        header,
        ...items.map(
          (item, index) => `${itemMarker(item, index, context.selectedIndex)}${item.label}`,
        ),
      ];
    case "navbar":
      return [
        header,
        context.columns < 40
          ? `${keyMark("[m]", context)} ${items[context.selectedIndex]?.label ?? "menu"}`
          : items
              .map(
                (item, index) => `${itemMarker(item, index, context.selectedIndex)}${item.label}`,
              )
              .join("  "),
      ];
    case "panel":
      return [
        borderLine(primitive.label, context),
        ...contentLines(primitive),
        borderLine("", context),
      ];
    case "dialog":
      return [
        borderLine(primitive.label, context),
        ...contentLines(primitive),
        ...(context.columns < 40
          ? [`${keyMark("[enter]", context)} activate`, `${keyMark("[esc]", context)} cancel`]
          : [`${keyMark("[enter]", context)} activate  ${keyMark("[esc]", context)} cancel`]),
        borderLine("", context),
      ];
    case "table":
      return variant === "records"
        ? recordLines(primitive, context)
        : tableLines(primitive, context);
    case "chart":
      return variant === "summary"
        ? chartSummary(primitive, context)
        : chartLines(primitive, context);
    case "tabs":
      return [
        header,
        items
          .map(
            (item, index) =>
              `${index === context.selectedIndex ? "[" : " "}${item.label}${index === context.selectedIndex ? "]" : " "}`,
          )
          .join(" "),
        `${keyMark("[←/→]", context)} move  ${keyMark("[enter]", context)} open`,
      ];
    case "list":
      return [
        header,
        ...items.map(
          (item, index) => `${itemMarker(item, index, context.selectedIndex)}${item.label}`,
        ),
      ];
    case "editor":
      return [
        header,
        ...contentLines(primitive),
        ...(context.columns < 40
          ? [`${keyMark("[tab]", context)} edit`, `${keyMark("[esc]", context)} cancel`]
          : [
              `${keyMark("[tab]", context)} edit  ${keyMark("[ctrl+s]", context)} save  ${keyMark("[esc]", context)} cancel`,
            ]),
      ];
  }
}

function tableLines(
  primitive: ResponsivePrimitiveInput,
  context: RenderContext,
): readonly string[] {
  const columns = primitive.columns ?? [];
  const rows = primitive.rows ?? [];
  const heading = columns.map((column) => column.label).join(" | ");
  return [
    focusMarker(primitive, context) + (primitive.label || "table"),
    heading,
    ...rows.map((row) => row.join(" | ")),
  ];
}

function recordLines(
  primitive: ResponsivePrimitiveInput,
  context: RenderContext,
): readonly string[] {
  const columns = primitive.columns ?? [];
  const rows = primitive.rows ?? [];
  const lines: string[] = [focusMarker(primitive, context) + primitive.label];
  rows.forEach((row, rowIndex) => {
    lines.push(`record ${rowIndex + 1}/${rows.length}`);
    row.forEach((value, columnIndex) =>
      lines.push(`${columns[columnIndex]?.label ?? `field ${columnIndex + 1}`}: ${value}`),
    );
  });
  lines.push(`${keyMark("[↑/↓]", context)} next record  ${keyMark("[enter]", context)} open`);
  return lines;
}

function chartLines(
  primitive: ResponsivePrimitiveInput,
  context: RenderContext,
): readonly string[] {
  const points = primitive.points ?? [];
  const glyphs = context.profile.ascii ? "._-^" : "▁▂▃▄▅▆▇█";
  const chart = points
    .map(
      (point) =>
        glyphs[Math.min(glyphs.length - 1, Math.max(0, Math.round(point * (glyphs.length - 1))))] ??
        "_",
    )
    .join("");
  return [
    focusMarker(primitive, context) + primitive.label,
    chart || "no chart data",
    "trend: " + (points.length > 1 ? "live" : "empty"),
  ];
}

function chartSummary(
  primitive: ResponsivePrimitiveInput,
  context: RenderContext,
): readonly string[] {
  const points = primitive.points ?? [];
  if (points.length === 0)
    return [
      focusMarker(primitive, context) + `${primitive.label}: no chart data`,
      `${keyMark("[enter]", context)} open chart`,
    ];
  const minimum = Math.min(...points);
  const maximum = Math.max(...points);
  const latest = points.at(-1) ?? minimum;
  return [
    focusMarker(primitive, context) + primitive.label,
    `latest: ${latest}  range: ${minimum}..${maximum}`,
    `${keyMark("[enter]", context)} open chart  ${keyMark("[esc]", context)} back`,
  ];
}

function contentLines(primitive: ResponsivePrimitiveInput): readonly string[] {
  const content = primitive.content ?? (primitive.text === undefined ? [] : [primitive.text]);
  return content.length === 0 ? [primitive.description ?? "no content"] : content;
}

function sourceNode(
  rendered: RenderedPrimitive,
  focusedId: bigint | null | undefined,
): AccessibilitySourceNode {
  const primitive = rendered.primitive;
  const selected = primitive.id === (focusedId ?? null);
  const role = roleFor(primitive.kind);
  const state: SemanticState = Object.freeze({
    checked: null,
    disabled: primitive.disabled === true,
    expanded: primitive.kind === "dialog" ? true : null,
    selected,
  });
  const itemText = (primitive.items ?? []).map((item) => item.label).join(", ");
  const value = primitive.value ?? (itemText === "" ? undefined : itemText);
  return {
    id: primitive.id,
    parentId: null,
    role,
    name: primitive.label,
    description: primitive.description ?? null,
    value,
    text: rendered.records.map((record) => record.text).join(" | "),
    state,
    actions: primitive.disabled === true ? [] : ["focus", "activate"],
    sensitive: primitive.sensitive === true,
  };
}

function roleFor(kind: ResponsivePrimitiveKind): AccessibilitySourceNode["role"] {
  switch (kind) {
    case "dialog":
      return "dialog";
    case "chart":
      return "chart";
    case "table":
      return "grid";
    case "tabs":
      return "tablist";
    case "list":
    case "sidebar":
      return "list";
    case "navbar":
      return "application";
    case "editor":
      return "textbox";
    case "panel":
      return "region";
  }
}

function solveResponsiveLayout(
  input: ResponsiveSurfaceInput,
  rendered: readonly RenderedPrimitive[],
) {
  const rootChildren = rendered.map((entry) => {
    const height = Math.max(1, Math.min(input.viewport.rows, entry.lines.length));
    return {
      id: layoutId(uint64(entry.primitive.id, "primitive ID")),
      width: fixed(input.viewport.columns),
      height: fixed(height),
      intrinsic: { width: input.viewport.columns, height },
    };
  });
  return solveLayout({
    viewport: input.viewport,
    root: {
      id: "responsive-root",
      direction: "column",
      width: fixed(input.viewport.columns),
      height: fixed(input.viewport.rows),
      overflow: "clip",
      children: rootChildren,
    },
  });
}

function normalizeProfile(profile: ResponsiveProfile | undefined): Required<ResponsiveProfile> {
  return Object.freeze({
    accessible: profile?.accessible ?? false,
    ascii: profile?.ascii ?? false,
    noColor: profile?.noColor ?? false,
    highContrast: profile?.highContrast ?? false,
    motion: profile?.motion ?? "none",
  });
}

function validateSurfaceInput(input: ResponsiveSurfaceInput): void {
  if (input === null || typeof input !== "object")
    invalid("a responsive surface input", "non-object");
  if (
    !Number.isSafeInteger(input.viewport.columns) ||
    input.viewport.columns < 1 ||
    input.viewport.columns > 32_768
  ) {
    invalid("viewport columns between 1 and 32768", String(input.viewport.columns));
  }
  if (
    !Number.isSafeInteger(input.viewport.rows) ||
    input.viewport.rows < 1 ||
    input.viewport.rows > 32_768
  ) {
    invalid("viewport rows between 1 and 32768", String(input.viewport.rows));
  }
  if (input.primitives.length > MAX_PRIMITIVES) {
    invalid(`at most ${MAX_PRIMITIVES} responsive primitives`, String(input.primitives.length));
  }
  uint64(input.sessionGeneration, "session generation");
  uint64(input.revision, "revision");
  const ids: string[] = [];
  for (const primitive of input.primitives) {
    const id = uint64(primitive.id, "primitive ID");
    if (ids.includes(id)) invalid("unique primitive IDs", id);
    ids.push(id);
    boundedText(primitive.label, "primitive label");
    for (const line of primitive.content ?? []) boundedText(line, "primitive content");
    const items = primitive.items ?? [];
    if (items.length > MAX_ITEMS)
      invalid(`at most ${MAX_ITEMS} primitive items`, String(items.length));
    for (const item of items) {
      uint64(item.id, "item ID");
      boundedText(item.label, "item label");
      if (item.value !== undefined) boundedText(item.value, "item value");
    }
  }
}

function itemMarker(item: ResponsiveItem, index: number, selectedIndex: number): string {
  if (item.disabled === true) return "- ";
  return index === selectedIndex || item.selected === true ? "> " : "  ";
}

function focusMarker(primitive: ResponsivePrimitiveInput, context: RenderContext): string {
  const marker = context.profile.highContrast ? "! " : "> ";
  return primitive.disabled === true ? "  " : marker;
}

function keyMark(key: string, context: RenderContext): string {
  return context.profile.highContrast ? key.toUpperCase() : key;
}

function borderLine(label: string, context: RenderContext): string {
  const horizontal = context.profile.ascii ? "-" : "─";
  const title = label === "" ? "" : ` ${label} `;
  return `${horizontal.repeat(Math.max(1, Math.floor((context.columns - title.length) / 2)))}${title}${horizontal.repeat(Math.max(1, context.columns - title.length))}`;
}

function fitLine(line: string, columns: number): string {
  if (columns <= 0) return "";
  const segmented = segmentUnicode({ text: line });
  if (!segmented.ok || segmented.value.maxLineWidth <= columns) return line;
  let width = 0;
  let output = "";
  for (const cluster of segmented.value.clusters) {
    if (cluster.kind === "hard-break" || width + cluster.width > columns) break;
    output += cluster.text;
    width += cluster.width;
  }
  return output;
}

function layoutId(id: string): string {
  return `responsive-${id}`;
}

function emptyRect(): LayoutRect {
  return { x: 0, y: 0, width: 0, height: 0 };
}

function boundedText(value: string, label: string): string {
  if (value.length > MAX_TEXT)
    invalid(`${label} no longer than ${MAX_TEXT} characters`, String(value.length));
  return value;
}

function uint64(value: bigint, label: string): string {
  if (typeof value !== "bigint" || value < 0n || value > 18_446_744_073_709_551_615n) {
    invalid(`${label} as an unsigned 64-bit bigint`, String(value));
  }
  return String(value);
}

function invalid(expected: string, received: string): never {
  throw new ResponsiveInputError(expected, received);
}

class ResponsiveInputError extends Error {
  readonly expected: string;
  readonly received: string;

  constructor(expected: string, received: string) {
    super(`invalid responsive primitive: ${received}`);
    this.name = "ResponsiveInputError";
    this.expected = expected;
    this.received = received;
  }
}

function primitiveFailure(cause: unknown): ContractResult<never> {
  const isInput = cause instanceof ResponsiveInputError;
  return {
    ok: false,
    error: {
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "schema.validate",
      severity: "error",
      retryability: "after-correction",
      terminalOutcome: "rejected",
      contractId: "sytui.primitives",
      contractRevision: "0.2",
      instanceId: null,
      generation: null,
      correlationId: null,
      traceId: null,
      cause: null,
      expected: [isInput ? cause.expected : "a valid responsive primitive surface"],
      received: [
        isInput ? cause.received : cause instanceof Error ? `<${cause.name}>` : "<unknown>",
      ],
      remedy: "repair the responsive primitive input and retry",
    },
  };
}
