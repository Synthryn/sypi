import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  sha256Text,
  type ContractResult,
} from "@sytui/spec";

import type {
  LayoutAxis,
  LayoutNode,
  LayoutOverlay,
  LayoutPlacement,
  LayoutRect,
  LayoutRequest,
  LayoutResult,
  LayoutViewport,
} from "./layout.ts";
import {
  INT32_MAX,
  INT32_MIN,
  LayoutInputError,
  MAX_NODES,
  invalid,
  limit,
  unsafe,
} from "./layout-solver-errors.ts";
import { createContext } from "./layout-solver-validation.ts";
import {
  add,
  addInsets,
  clamp,
  compare,
  divide,
  insets,
  integer,
  intrinsicSize,
  maximum,
  multiply,
  resolveLength,
  rootDimension,
  subtract,
  zero,
} from "./layout-solver-math.ts";
import type {
  IntRect,
  LayoutContext,
  MutablePlacement,
  Rational,
  RationalRect,
  Track,
} from "./layout-solver-types.ts";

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
          contractRevision: SYTUI_CORE_REVISION,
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
        contractRevision: SYTUI_CORE_REVISION,
      }),
    });
  }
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
