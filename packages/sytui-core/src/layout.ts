import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  sha256Text,
  type ContractResult,
} from "@sytui/spec";

const MAX_NODES = 4096;
const MAX_DEPTH = 64;
const MAX_VIEWPORT = 32768;
const MAX_RATIONAL_COMPONENT = 1n << 256n;
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;

export type LayoutAxis = "row" | "column";
export type LayoutOverflow = "visible" | "clip" | "scroll";
export type LayoutAlignment = "start" | "center" | "end" | "stretch" | "space-between";

export type LayoutLength =
  | Readonly<{ readonly kind: "fixed"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly value: string }>
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "flex"; readonly grow: string; readonly shrink?: string }>;

export interface LayoutInsets {
  readonly top?: number;
  readonly right?: number;
  readonly bottom?: number;
  readonly left?: number;
}

export interface LayoutIntrinsicSize {
  readonly width: number;
  readonly height: number;
}

export interface LayoutNode {
  readonly id: string;
  readonly direction?: LayoutAxis;
  readonly reverse?: boolean;
  readonly width?: LayoutLength;
  readonly height?: LayoutLength;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly minHeight?: number;
  readonly maxHeight?: number;
  readonly margin?: LayoutInsets;
  readonly padding?: LayoutInsets;
  readonly border?: LayoutInsets;
  readonly gap?: number;
  readonly justify?: LayoutAlignment;
  readonly align?: LayoutAlignment;
  readonly overflow?: LayoutOverflow;
  readonly scroll?: Readonly<{ readonly columns?: number; readonly rows?: number }>;
  readonly intrinsic?: LayoutIntrinsicSize;
  readonly children?: readonly LayoutNode[];
}

export interface LayoutViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface LayoutCondition {
  readonly name: string;
  readonly minColumns?: number;
  readonly maxColumns?: number;
  readonly minRows?: number;
  readonly maxRows?: number;
}

export interface LayoutOverlay {
  readonly id: string;
  readonly ownerId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly zIndex: number;
  readonly clipToOwner?: boolean;
}

export interface LayoutRequest {
  readonly viewport: LayoutViewport;
  readonly root: LayoutNode;
  readonly conditions?: readonly LayoutCondition[];
  readonly overlays?: readonly LayoutOverlay[];
}

export interface LayoutRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface LayoutPlacement {
  readonly id: string;
  readonly ownerId: string | null;
  readonly rect: LayoutRect;
  readonly contentRect: LayoutRect;
  readonly clippedRect: LayoutRect | null;
  readonly visible: boolean;
  readonly isOverlay: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
}

export interface LayoutDiagnostic {
  readonly code: "LAYOUT_PERCENTAGE_AUTO" | "LAYOUT_CLAMPED";
  readonly nodeId: string;
  readonly axis: "width" | "height" | null;
}

export interface LayoutResult {
  readonly viewport: LayoutViewport;
  readonly placements: readonly LayoutPlacement[];
  readonly activeConditions: readonly string[];
  readonly diagnostics: readonly LayoutDiagnostic[];
  readonly canonicalJson: string;
  readonly semanticHash: string;
}

export function fixed(value: number): LayoutLength {
  return Object.freeze({ kind: "fixed", value });
}

export function percent(value: string): LayoutLength {
  return Object.freeze({ kind: "percent", value });
}

export function auto(): LayoutLength {
  return Object.freeze({ kind: "auto" });
}

export function flex(grow: string, shrink = "1"): LayoutLength {
  return Object.freeze({ kind: "flex", grow, shrink });
}

export function solveLayout(request: LayoutRequest): ContractResult<LayoutResult> {
  try {
    const context = createContext(request);
    const intrinsic = intrinsicSize(request.root);
    const width = rootDimension(
      request.root.width,
      request.viewport.columns,
      intrinsic.width,
      request.root.minWidth,
      request.root.maxWidth,
    );
    const height = rootDimension(
      request.root.height,
      request.viewport.rows,
      intrinsic.height,
      request.root.minHeight,
      request.root.maxHeight,
    );
    const rootBox: RationalRect = {
      x: zero(),
      y: zero(),
      width,
      height,
    };
    layoutNode(context, request.root, rootBox, rootClip(request.viewport), null);
    layoutOverlays(context, request.overlays ?? []);
    return contractSuccess(buildResult(context));
  } catch (cause: unknown) {
    if (cause instanceof LayoutInputError) {
      return contractFailure({
        code: cause.code,
        class: cause.code === "SYTUI_AXIS_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
        operation: "schema.validate",
        expected: [cause.expected],
        received: [cause.received],
        remedy: cause.remedy,
        context: contractErrorContext({
          contractId: "sytui.core",
          contractRevision: "0.2",
        }),
      });
    }
    return contractFailure({
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "schema.validate",
      expected: ["a valid deterministic layout request"],
      received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
      remedy: "repair the layout request and retry",
      context: contractErrorContext({
        contractId: "sytui.core",
        contractRevision: "0.2",
      }),
    });
  }
}

interface Rational {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

interface RationalRect {
  readonly x: Rational;
  readonly y: Rational;
  readonly width: Rational;
  readonly height: Rational;
}

interface IntRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

interface Track {
  readonly node: LayoutNode;
  readonly marginBefore: number;
  readonly marginAfter: number;
  readonly min: Rational;
  readonly max: Rational | null;
  readonly grow: Rational;
  readonly shrink: Rational;
  readonly basis: Rational;
  size: Rational;
  frozen: boolean;
}

interface LayoutContext {
  readonly request: LayoutRequest;
  readonly placements: MutablePlacement[];
  readonly diagnostics: LayoutDiagnostic[];
  readonly activeConditions: string[];
  placementOrder: number;
  nodeCount: number;
}

interface MutablePlacement {
  readonly id: string;
  readonly ownerId: string | null;
  readonly rect: LayoutRect;
  readonly contentRect: LayoutRect;
  readonly clippedRect: LayoutRect | null;
  readonly visible: boolean;
  readonly isOverlay: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
}

type LayoutFailureCode =
  | "SYTUI_AXIS_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER";

class LayoutInputError extends Error {
  readonly code: LayoutFailureCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: LayoutFailureCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "LayoutInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

function createContext(request: LayoutRequest): LayoutContext {
  validateRequest(request);
  const activeConditions = (request.conditions ?? [])
    .filter((condition) => conditionMatches(condition, request.viewport))
    .map((condition) => condition.name);
  return {
    request,
    placements: [],
    diagnostics: [],
    activeConditions,
    placementOrder: 0,
    nodeCount: 0,
  };
}

function validateRequest(request: LayoutRequest): void {
  if (request === null || typeof request !== "object") {
    invalid("a layout request object", "non-object");
  }
  validateViewport(request.viewport);
  validateNode(request.root, 0, [], []);
  const conditions = request.conditions ?? [];
  const conditionNames: string[] = [];
  for (const condition of conditions) {
    if (condition.name.length === 0 || condition.name.length > 64) {
      invalid("a condition name between 1 and 64 characters", condition.name);
    }
    if (conditionNames.includes(condition.name)) {
      invalid("unique condition names", condition.name);
    }
    conditionNames.push(condition.name);
    validateOptionalBound(condition.minColumns, "condition minColumns");
    validateOptionalBound(condition.maxColumns, "condition maxColumns");
    validateOptionalBound(condition.minRows, "condition minRows");
    validateOptionalBound(condition.maxRows, "condition maxRows");
    if (
      condition.minColumns !== undefined &&
      condition.maxColumns !== undefined &&
      condition.minColumns > condition.maxColumns
    ) {
      invalid("condition minimum no larger than maximum", condition.name);
    }
    if (
      condition.minRows !== undefined &&
      condition.maxRows !== undefined &&
      condition.minRows > condition.maxRows
    ) {
      invalid("condition minimum no larger than maximum", condition.name);
    }
  }
  const overlays = request.overlays ?? [];
  if (overlays.length > MAX_NODES) limit("overlay count", overlays.length);
  const overlayIds: string[] = [];
  for (const overlay of overlays) {
    validateId(overlay.id);
    if (overlayIds.includes(overlay.id)) invalid("unique overlay IDs", overlay.id);
    if (request.root !== undefined && containsNodeId(request.root, overlay.id)) {
      invalid("overlay IDs distinct from node IDs", overlay.id);
    }
    if (overlay.ownerId.length === 0) invalid("an overlay owner ID", "empty owner ID");
    overlayIds.push(overlay.id);
    validateInt32(overlay.x, "overlay x");
    validateInt32(overlay.y, "overlay y");
    validateNonnegativeInt32(overlay.width, "overlay width");
    validateNonnegativeInt32(overlay.height, "overlay height");
    validateInt32(overlay.zIndex, "overlay zIndex");
  }
}

function validateViewport(viewport: LayoutViewport): void {
  if (viewport === null || typeof viewport !== "object")
    invalid("an integer viewport", "non-object");
  validateBoundedViewport(viewport.columns, "viewport columns");
  validateBoundedViewport(viewport.rows, "viewport rows");
}

function validateBoundedViewport(value: number, label: string): void {
  validateNonnegativeInt(value, label);
  if (value > MAX_VIEWPORT) limit(label, value);
}

function validateNode(node: LayoutNode, depth: number, ancestors: string[], ids: string[]): void {
  if (depth > MAX_DEPTH) limit("layout depth", depth);
  if (node === null || typeof node !== "object") invalid("a layout node", "non-object");
  validateId(node.id);
  if (ancestors.includes(node.id)) invalid("an acyclic layout tree", node.id);
  if (ids.includes(node.id)) invalid("unique layout IDs", node.id);
  ids.push(node.id);
  if (node.children !== undefined && node.children.length > MAX_NODES)
    limit("child count", node.children.length);
  validateLength(node.width, `${node.id}.width`);
  validateLength(node.height, `${node.id}.height`);
  validateOptionalBound(node.minWidth, `${node.id}.minWidth`);
  validateOptionalBound(node.maxWidth, `${node.id}.maxWidth`);
  validateOptionalBound(node.minHeight, `${node.id}.minHeight`);
  validateOptionalBound(node.maxHeight, `${node.id}.maxHeight`);
  if (node.minWidth !== undefined && node.maxWidth !== undefined && node.minWidth > node.maxWidth) {
    invalid("minimum width no larger than maximum width", node.id);
  }
  if (
    node.minHeight !== undefined &&
    node.maxHeight !== undefined &&
    node.minHeight > node.maxHeight
  ) {
    invalid("minimum height no larger than maximum height", node.id);
  }
  validateInsets(node.margin, `${node.id}.margin`);
  validateInsets(node.padding, `${node.id}.padding`);
  validateInsets(node.border, `${node.id}.border`);
  validateOptionalBound(node.gap, `${node.id}.gap`);
  if (node.scroll !== undefined) {
    validateOptionalBound(node.scroll.columns, `${node.id}.scroll.columns`);
    validateOptionalBound(node.scroll.rows, `${node.id}.scroll.rows`);
  }
  if (node.intrinsic !== undefined) {
    validateNonnegativeInt(node.intrinsic.width, `${node.id}.intrinsic.width`);
    validateNonnegativeInt(node.intrinsic.height, `${node.id}.intrinsic.height`);
  }
  const nextAncestors = [...ancestors, node.id];
  for (const child of node.children ?? []) validateNode(child, depth + 1, nextAncestors, ids);
}

function containsNodeId(node: LayoutNode, id: string): boolean {
  if (node.id === id) return true;
  return (node.children ?? []).some((child) => containsNodeId(child, id));
}

function validateId(id: string): void {
  if (typeof id !== "string" || id.length === 0 || id.length > 128) {
    invalid("a non-empty layout ID between 1 and 128 characters", id);
  }
}

function validateLength(length: LayoutLength | undefined, label: string): void {
  if (length === undefined || length.kind === "auto") return;
  if (length.kind === "fixed") {
    validateNonnegativeInt(length.value, `${label} fixed length`);
    return;
  }
  if (length.kind === "percent") {
    const ratio = parseDecimal(length.value, label);
    if (compare(ratio, zero()) < 0) invalid("a non-negative percentage", length.value);
    return;
  }
  if (length.kind === "flex") {
    const grow = parseDecimal(length.grow, `${label} grow`);
    const shrink = parseDecimal(length.shrink ?? "1", `${label} shrink`);
    if (compare(grow, zero()) < 0 || compare(shrink, zero()) < 0) {
      invalid("non-negative flex weights", `${label} flex`);
    }
    return;
  }
  invalid("a recognized layout length", label);
}

function validateInsets(value: LayoutInsets | undefined, label: string): void {
  if (value === undefined) return;
  validateOptionalBound(value.top, `${label}.top`);
  validateOptionalBound(value.right, `${label}.right`);
  validateOptionalBound(value.bottom, `${label}.bottom`);
  validateOptionalBound(value.left, `${label}.left`);
}

function validateOptionalBound(value: number | undefined, label: string): void {
  if (value !== undefined) validateNonnegativeInt(value, label);
}

function validateNonnegativeInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) unsafe(label, value);
}

function validateInt32(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < INT32_MIN || value > INT32_MAX) unsafe(label, value);
}

function validateNonnegativeInt32(value: number, label: string): void {
  validateInt32(value, label);
  if (value < 0) unsafe(label, value);
}

function invalid(expected: string, received: string): never {
  throw new LayoutInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    expected,
    received,
    "send a complete closed layout value with the documented discriminants",
  );
}

function unsafe(label: string, received: number): never {
  throw new LayoutInputError(
    "SYTUI_BOUNDARY_UNSAFE_NUMBER",
    `${label} as a safe integer`,
    `${label}=${String(received)}`,
    "replace the value with a bounded integer cell measurement",
  );
}

function limit(label: string, received: number): never {
  throw new LayoutInputError(
    "SYTUI_AXIS_LIMIT_EXCEEDED",
    `${label} within the SyTUI layout limit`,
    `${label}=${String(received)}`,
    "reduce the layout tree, viewport, or overlay count and retry",
  );
}

function zero(): Rational {
  return { numerator: 0n, denominator: 1n };
}

function integer(value: number): Rational {
  return { numerator: BigInt(value), denominator: 1n };
}

function rational(numerator: bigint, denominator: bigint): Rational {
  if (denominator === 0n) invalid("a non-zero rational denominator", "zero denominator");
  let nextNumerator = numerator;
  let nextDenominator = denominator;
  if (nextDenominator < 0n) {
    nextNumerator = -nextNumerator;
    nextDenominator = -nextDenominator;
  }
  const divisor = gcd(abs(nextNumerator), nextDenominator);
  const normalized = {
    numerator: nextNumerator / divisor,
    denominator: nextDenominator / divisor,
  };
  if (
    abs(normalized.numerator) > MAX_RATIONAL_COMPONENT ||
    normalized.denominator > MAX_RATIONAL_COMPONENT
  ) {
    limit("rational component", Number.MAX_SAFE_INTEGER);
  }
  return normalized;
}

function add(left: Rational, right: Rational): Rational {
  return rational(
    left.numerator * right.denominator + right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}

function subtract(left: Rational, right: Rational): Rational {
  return add(left, negate(right));
}

function multiply(left: Rational, right: Rational): Rational {
  return rational(left.numerator * right.numerator, left.denominator * right.denominator);
}

function divide(left: Rational, right: Rational): Rational {
  return rational(left.numerator * right.denominator, left.denominator * right.numerator);
}

function negate(value: Rational): Rational {
  return rational(-value.numerator, value.denominator);
}

function gcd(left: bigint, right: bigint): bigint {
  let a = left;
  let b = right;
  while (b !== 0n) {
    const next = a % b;
    a = b;
    b = next;
  }
  return a === 0n ? 1n : a;
}

function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function compare(left: Rational, right: Rational): number {
  const difference = left.numerator * right.denominator - right.numerator * left.denominator;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

function maximum(left: Rational, right: Rational): Rational {
  return compare(left, right) >= 0 ? left : right;
}

function minimum(left: Rational, right: Rational): Rational {
  return compare(left, right) <= 0 ? left : right;
}

function parseDecimal(value: string, label: string): Rational {
  const normalized = value.endsWith("%") ? value.slice(0, -1) : value;
  const match = /^(\d+)(?:\.(\d+))?$/u.exec(normalized);
  if (match === null) invalid(`${label} as a non-negative decimal`, value);
  const whole = match[1];
  const fraction = match[2] ?? "";
  if (fraction.length > 18) limit(`${label} decimal precision`, fraction.length);
  const denominator = 10n ** BigInt(fraction.length);
  const numerator = BigInt(whole + fraction);
  return rational(numerator, denominator);
}

function insets(value: LayoutInsets | undefined): Insets {
  return {
    top: value?.top ?? 0,
    right: value?.right ?? 0,
    bottom: value?.bottom ?? 0,
    left: value?.left ?? 0,
  };
}

function intrinsicSize(
  node: LayoutNode,
): Readonly<{ readonly width: Rational; readonly height: Rational }> {
  if (node.intrinsic !== undefined) {
    return { width: integer(node.intrinsic.width), height: integer(node.intrinsic.height) };
  }
  const children = node.children ?? [];
  const boxInsets = addInsets(insets(node.padding), insets(node.border));
  if (children.length === 0) return { width: zero(), height: zero() };
  const axis = node.direction ?? "column";
  const gap = integer(node.gap ?? 0);
  let width = zero();
  let height = zero();
  for (const child of children) {
    const childSize = intrinsicSize(child);
    const childMargin = insets(child.margin);
    const childWidth = add(childSize.width, integer(childMargin.left + childMargin.right));
    const childHeight = add(childSize.height, integer(childMargin.top + childMargin.bottom));
    if (axis === "row") {
      width = add(width, childWidth);
      height = maximum(height, childHeight);
    } else {
      width = maximum(width, childWidth);
      height = add(height, childHeight);
    }
  }
  const gaps = children.length > 1 ? multiply(gap, integer(children.length - 1)) : zero();
  if (axis === "row") width = add(width, gaps);
  else height = add(height, gaps);
  return {
    width: add(width, integer(boxInsets.left + boxInsets.right)),
    height: add(height, integer(boxInsets.top + boxInsets.bottom)),
  };
}

function addInsets(left: Insets, right: Insets): Insets {
  return {
    top: left.top + right.top,
    right: left.right + right.right,
    bottom: left.bottom + right.bottom,
    left: left.left + right.left,
  };
}

function resolveLength(
  length: LayoutLength | undefined,
  available: Rational,
  intrinsic: Rational,
): Readonly<{ readonly size: Rational; readonly grow: Rational; readonly shrink: Rational }> {
  if (length === undefined || length.kind === "auto")
    return { size: intrinsic, grow: zero(), shrink: zero() };
  if (length.kind === "fixed") return { size: integer(length.value), grow: zero(), shrink: zero() };
  if (length.kind === "percent") {
    return {
      size: divide(multiply(available, parseDecimal(length.value, "percentage")), integer(100)),
      grow: zero(),
      shrink: zero(),
    };
  }
  return {
    size: intrinsic,
    grow: parseDecimal(length.grow, "flex grow"),
    shrink: parseDecimal(length.shrink ?? "1", "flex shrink"),
  };
}

function rootDimension(
  length: LayoutLength | undefined,
  viewportSize: number,
  intrinsic: Rational,
  minimumValue: number | undefined,
  maximumValue: number | undefined,
): Rational {
  const resolved =
    length === undefined
      ? integer(viewportSize)
      : resolveLength(length, integer(viewportSize), intrinsic).size;
  return clamp(
    resolved,
    integer(minimumValue ?? 0),
    maximumValue === undefined ? null : integer(maximumValue),
  );
}

function clamp(value: Rational, minimumValue: Rational, maximumValue: Rational | null): Rational {
  const lower = maximum(value, minimumValue);
  return maximumValue === null ? lower : minimum(lower, maximumValue);
}

function layoutNode(
  context: LayoutContext,
  node: LayoutNode,
  box: RationalRect,
  inheritedClip: IntRect,
  ownerId: string | null,
): void {
  context.nodeCount += 1;
  if (context.nodeCount > MAX_NODES) limit("node count", context.nodeCount);
  const rect = quantizeRect(box);
  const nodeInsets = addInsets(insets(node.padding), insets(node.border));
  const content = {
    x: add(box.x, integer(nodeInsets.left)),
    y: add(box.y, integer(nodeInsets.top)),
    width: maximum(zero(), subtract(box.width, integer(nodeInsets.left + nodeInsets.right))),
    height: maximum(zero(), subtract(box.height, integer(nodeInsets.top + nodeInsets.bottom))),
  };
  const contentRect = quantizeRect(content);
  const clippedRect = intersect(inheritedClip, rect);
  const sourceOrder = context.placementOrder;
  context.placementOrder += 1;
  context.placements.push({
    id: node.id,
    ownerId,
    rect,
    contentRect,
    clippedRect,
    visible: clippedRect !== null && clippedRect.width > 0 && clippedRect.height > 0,
    isOverlay: false,
    zIndex: 0,
    sourceOrder,
  });
  const children = node.children ?? [];
  if (children.length === 0) return;
  const axis = node.direction ?? "column";
  const gap = integer(node.gap ?? 0);
  const mainSize = axis === "row" ? content.width : content.height;
  const crossSize = axis === "row" ? content.height : content.width;
  const tracks = createTracks(children, axis, mainSize, node.reverse ?? false);
  const gapTotal = multiply(gap, integer(Math.max(0, children.length - 1)));
  const marginTotal = sumMargins(tracks);
  const trackAvailable = maximum(zero(), subtract(mainSize, add(gapTotal, marginTotal)));
  const sizes = allocateTracks(tracks, trackAvailable);
  const baseUsed = add(add(gapTotal, marginTotal), sum(sizes));
  const remaining = maximum(zero(), subtract(mainSize, baseUsed));
  const justify = node.justify ?? "start";
  const between =
    justify === "space-between" && children.length > 1
      ? divide(remaining, integer(children.length - 1))
      : zero();
  const leading =
    justify === "center" ? divide(remaining, integer(2)) : justify === "end" ? remaining : zero();
  const childClip =
    node.overflow === "visible"
      ? inheritedClip
      : (intersect(inheritedClip, contentRect) ?? emptyRect());
  const scroll = node.scroll ?? {};
  let cursor = leading;
  for (let index = 0; index < tracks.length; index += 1) {
    const track = tracks[index];
    const size = sizes[index];
    const before = track.marginBefore;
    const after = track.marginAfter;
    const logicalStart = add(cursor, integer(before));
    const logicalEnd = add(logicalStart, size);
    const mainOrigin = axis === "row" ? content.x : content.y;
    const mainStart = node.reverse
      ? add(mainOrigin, subtract(mainSize, logicalEnd))
      : add(mainOrigin, logicalStart);
    const mainEnd = node.reverse
      ? add(mainOrigin, subtract(mainSize, logicalStart))
      : add(mainOrigin, logicalEnd);
    const child = track.node;
    const childSize = intrinsicSize(child);
    const crossInsets = insets(child.margin);
    const crossBefore = axis === "row" ? crossInsets.top : crossInsets.left;
    const crossAfter = axis === "row" ? crossInsets.bottom : crossInsets.right;
    const explicitCross = axis === "row" ? child.height : child.width;
    const availableCross = maximum(zero(), subtract(crossSize, integer(crossBefore + crossAfter)));
    const resolvedCross = resolveLength(
      explicitCross,
      availableCross,
      axis === "row" ? childSize.height : childSize.width,
    );
    const crossLength =
      (node.align ?? "stretch") === "stretch" && explicitCross === undefined
        ? availableCross
        : resolvedCross.size;
    const boundedCross = clamp(
      crossLength,
      integer(axis === "row" ? (child.minHeight ?? 0) : (child.minWidth ?? 0)),
      axis === "row"
        ? child.maxHeight === undefined
          ? null
          : integer(child.maxHeight)
        : child.maxWidth === undefined
          ? null
          : integer(child.maxWidth),
    );
    const crossRemaining = maximum(zero(), subtract(availableCross, boundedCross));
    const crossAlign = node.align ?? "stretch";
    const crossOffset =
      crossAlign === "center"
        ? divide(crossRemaining, integer(2))
        : crossAlign === "end"
          ? crossRemaining
          : zero();
    const crossOrigin = axis === "row" ? content.y : content.x;
    const crossStart = add(crossOrigin, integer(crossBefore));
    const positionedCross = add(crossStart, crossOffset);
    const childBox =
      axis === "row"
        ? {
            x: subtract(mainStart, integer(scroll.columns ?? 0)),
            y: subtract(positionedCross, integer(scroll.rows ?? 0)),
            width: subtract(mainEnd, mainStart),
            height: boundedCross,
          }
        : {
            x: subtract(positionedCross, integer(scroll.columns ?? 0)),
            y: subtract(mainStart, integer(scroll.rows ?? 0)),
            width: boundedCross,
            height: subtract(mainEnd, mainStart),
          };
    layoutNode(context, child, childBox, childClip, node.id);
    cursor = add(cursor, integer(before + after));
    cursor = add(cursor, size);
    if (index < tracks.length - 1) cursor = add(cursor, add(gap, between));
  }
}

function createTracks(
  children: readonly LayoutNode[],
  axis: LayoutAxis,
  available: Rational,
  reverse: boolean,
): Track[] {
  const tracks: Track[] = [];
  for (const child of children) {
    const margin = insets(child.margin);
    const childIntrinsic = intrinsicSize(child);
    const mainLength = axis === "row" ? child.width : child.height;
    const intrinsicMain = axis === "row" ? childIntrinsic.width : childIntrinsic.height;
    const resolved = resolveLength(mainLength, available, intrinsicMain);
    const marginBefore = reverse
      ? axis === "row"
        ? margin.right
        : margin.bottom
      : axis === "row"
        ? margin.left
        : margin.top;
    const marginAfter = reverse
      ? axis === "row"
        ? margin.left
        : margin.top
      : axis === "row"
        ? margin.right
        : margin.bottom;
    const min = integer(axis === "row" ? (child.minWidth ?? 0) : (child.minHeight ?? 0));
    const maximumSize = axis === "row" ? child.maxWidth : child.maxHeight;
    const max = maximumSize === undefined ? null : integer(maximumSize);
    tracks.push({
      node: child,
      marginBefore,
      marginAfter,
      min,
      max,
      grow: resolved.grow,
      shrink: resolved.shrink,
      basis: resolved.size,
      size: clamp(resolved.size, min, max),
      frozen: false,
    });
  }
  return tracks;
}

function allocateTracks(tracks: Track[], available: Rational): Rational[] {
  const sizes = tracks.map((track) => track.size);
  distributePositive(tracks, sizes, available);
  distributeNegative(tracks, sizes, available);
  return sizes;
}

function distributePositive(tracks: Track[], sizes: Rational[], available: Rational): void {
  for (let pass = 0; pass <= tracks.length; pass += 1) {
    const residual = subtract(available, sum(sizes));
    if (compare(residual, zero()) <= 0) return;
    const candidates = tracks.filter((track) => !track.frozen && compare(track.grow, zero()) > 0);
    const weight = candidates.reduce((total, track) => add(total, track.grow), zero());
    if (candidates.length === 0 || compare(weight, zero()) === 0) return;
    let froze = false;
    for (let index = 0; index < tracks.length; index += 1) {
      const track = tracks[index];
      if (track.frozen || compare(track.grow, zero()) === 0) continue;
      const desired = add(sizes[index], multiply(residual, divide(track.grow, weight)));
      const bounded = clamp(desired, track.min, track.max);
      sizes[index] = bounded;
      if (compare(bounded, desired) !== 0) {
        track.frozen = true;
        froze = true;
      }
    }
    if (!froze) return;
  }
}

function distributeNegative(tracks: Track[], sizes: Rational[], available: Rational): void {
  for (let pass = 0; pass <= tracks.length; pass += 1) {
    const residual = subtract(available, sum(sizes));
    if (compare(residual, zero()) >= 0) return;
    const candidates = tracks.filter((track) => !track.frozen && compare(track.shrink, zero()) > 0);
    const weights = candidates.map((track) => multiply(track.shrink, track.basis));
    const weight = weights.reduce((total, value) => add(total, value), zero());
    if (candidates.length === 0 || compare(weight, zero()) === 0) return;
    let froze = false;
    let candidateIndex = 0;
    for (let index = 0; index < tracks.length; index += 1) {
      const track = tracks[index];
      if (track.frozen || compare(track.shrink, zero()) === 0) continue;
      const share = weights[candidateIndex];
      candidateIndex += 1;
      const desired = add(sizes[index], multiply(residual, divide(share, weight)));
      const bounded = clamp(desired, track.min, track.max);
      sizes[index] = bounded;
      if (compare(bounded, desired) !== 0) {
        track.frozen = true;
        froze = true;
      }
    }
    if (!froze) return;
  }
}

function sum(values: readonly Rational[]): Rational {
  return values.reduce((total, value) => add(total, value), zero());
}

function sumMargins(tracks: readonly Track[]): Rational {
  return tracks.reduce(
    (total, track) => add(total, integer(track.marginBefore + track.marginAfter)),
    zero(),
  );
}

function layoutOverlays(context: LayoutContext, overlays: readonly LayoutOverlay[]): void {
  const clip = rootClip(context.request.viewport);
  for (const overlay of overlays) {
    const owner = context.placements.find(
      (placement) => placement.id === overlay.ownerId && !placement.isOverlay,
    );
    if (owner === undefined) invalid("an overlay owner in the admitted scene", overlay.ownerId);
    const rect = { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height };
    const ownerClip =
      overlay.clipToOwner === false
        ? clip
        : (intersect(clip, owner.clippedRect ?? owner.rect) ?? emptyRect());
    const clippedRect = intersect(ownerClip, rect);
    const sourceOrder = context.placementOrder;
    context.placementOrder += 1;
    context.placements.push({
      id: overlay.id,
      ownerId: overlay.ownerId,
      rect,
      contentRect: rect,
      clippedRect,
      visible: clippedRect !== null && clippedRect.width > 0 && clippedRect.height > 0,
      isOverlay: true,
      zIndex: overlay.zIndex,
      sourceOrder,
    });
  }
}

function buildResult(context: LayoutContext): LayoutResult {
  const placements = context.placements.map(freezePlacement);
  const hashInput = {
    viewport: context.request.viewport,
    activeConditions: context.activeConditions,
    placements,
    diagnostics: context.diagnostics,
  };
  const canonicalJson = JSON.stringify(hashInput);
  return Object.freeze({
    viewport: Object.freeze({ ...context.request.viewport }),
    placements: Object.freeze(placements),
    activeConditions: Object.freeze([...context.activeConditions]),
    diagnostics: Object.freeze([...context.diagnostics]),
    canonicalJson,
    semanticHash: sha256Text(canonicalJson),
  });
}

function freezePlacement(placement: MutablePlacement): LayoutPlacement {
  return Object.freeze({
    ...placement,
    clippedRect: placement.clippedRect === null ? null : freezeRect(placement.clippedRect),
    contentRect: freezeRect(placement.contentRect),
    rect: freezeRect(placement.rect),
  });
}

function freezeRect(rect: LayoutRect): LayoutRect {
  return Object.freeze({ ...rect });
}

function quantizeRect(rect: RationalRect): LayoutRect {
  const x = quantize(rect.x);
  const y = quantize(rect.y);
  const right = quantize(add(rect.x, rect.width));
  const bottom = quantize(add(rect.y, rect.height));
  return {
    x,
    y,
    width: right - x,
    height: bottom - y,
  };
}

function quantize(value: Rational): number {
  const quotient = floorDiv(value.numerator, value.denominator);
  const remainder = value.numerator - quotient * value.denominator;
  const doubled = remainder * 2n;
  const rounded =
    doubled < value.denominator
      ? quotient
      : doubled > value.denominator
        ? quotient + 1n
        : quotient % 2n === 0n
          ? quotient
          : quotient + 1n;
  if (rounded < BigInt(INT32_MIN) || rounded > BigInt(INT32_MAX))
    unsafe("quantized coordinate", Number.MAX_SAFE_INTEGER);
  return Number(rounded);
}

function floorDiv(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return remainder < 0n ? quotient - 1n : quotient;
}

function rootClip(viewport: LayoutViewport): IntRect {
  return { x: 0, y: 0, width: viewport.columns, height: viewport.rows };
}

function emptyRect(): IntRect {
  return { x: 0, y: 0, width: 0, height: 0 };
}

function intersect(left: IntRect, right: IntRect): IntRect | null {
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const rightEdge = Math.min(left.x + left.width, right.x + right.width);
  const bottomEdge = Math.min(left.y + left.height, right.y + right.height);
  if (rightEdge <= x || bottomEdge <= y) return null;
  return { x, y, width: rightEdge - x, height: bottomEdge - y };
}

function conditionMatches(condition: LayoutCondition, viewport: LayoutViewport): boolean {
  return (
    (condition.minColumns === undefined || viewport.columns >= condition.minColumns) &&
    (condition.maxColumns === undefined || viewport.columns <= condition.maxColumns) &&
    (condition.minRows === undefined || viewport.rows >= condition.minRows) &&
    (condition.maxRows === undefined || viewport.rows <= condition.maxRows)
  );
}
