import type {
  LayoutCondition,
  LayoutInsets,
  LayoutLength,
  LayoutNode,
  LayoutRequest,
  LayoutViewport,
} from "./layout.ts";
import { compare, parseDecimal, zero } from "./layout-solver-math.ts";
import {
  INT32_MAX,
  INT32_MIN,
  MAX_DEPTH,
  MAX_NODES,
  MAX_VIEWPORT,
  invalid,
  limit,
  unsafe,
} from "./layout-solver-errors.ts";
import type { LayoutContext } from "./layout-solver-types.ts";

export function createContext(request: LayoutRequest): LayoutContext {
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
export function conditionMatches(condition: LayoutCondition, viewport: LayoutViewport): boolean {
  return (
    (condition.minColumns === undefined || viewport.columns >= condition.minColumns) &&
    (condition.maxColumns === undefined || viewport.columns <= condition.maxColumns) &&
    (condition.minRows === undefined || viewport.rows >= condition.minRows) &&
    (condition.maxRows === undefined || viewport.rows <= condition.maxRows)
  );
}
