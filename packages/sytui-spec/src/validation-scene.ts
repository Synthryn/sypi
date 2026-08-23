import type { JsonValue } from "./json.ts";
import {
  asJsonArray,
  asJsonObject,
  collectUniqueIds,
  crossReferenceIssue,
  detectGraphCycle,
  internalShapeIssue,
  numberField,
  orderedIssue,
  primitiveKindsAgree,
  stringField,
  type ValidationIssue,
  uint64Field,
} from "./validation-shared.ts";

export function validateScene(value: JsonValue): ValidationIssue | null {
  const scene = asJsonObject(value);
  if (scene === null) return internalShapeIssue("$");
  const surfaces = asJsonArray(scene.surfaces);
  const roots = asJsonArray(scene.roots);
  const nodes = asJsonArray(scene.nodes);
  if (surfaces === null || roots === null || nodes === null) return internalShapeIssue("$");
  const surfaceIds = collectUniqueIds(surfaces, "$.surfaces");
  if (surfaceIds.issue !== null) return surfaceIds.issue;
  const nodeIds = collectUniqueIds(nodes, "$.nodes");
  if (nodeIds.issue !== null) return nodeIds.issue;
  const rootSurfaceIds = new Set<string>();
  const rootedNodeIds = new Set<string>();
  for (let index = 0; index < roots.length; index += 1) {
    const root = asJsonObject(roots[index]);
    const surfaceId = stringField(root, "surfaceId");
    const nodeId = stringField(root, "nodeId");
    if (surfaceId === null || nodeId === null) return internalShapeIssue(`$.roots[${index}]`);
    if (!surfaceIds.ids.has(surfaceId) || !nodeIds.ids.has(nodeId)) {
      return crossReferenceIssue(`$.roots[${index}]`, "an existing surface and node reference");
    }
    if (rootSurfaceIds.has(surfaceId) || rootedNodeIds.has(nodeId)) {
      return crossReferenceIssue(`$.roots[${index}]`, "one unique root per surface and root node");
    }
    rootSurfaceIds.add(surfaceId);
    rootedNodeIds.add(nodeId);
  }
  if (rootSurfaceIds.size !== surfaceIds.ids.size) {
    return crossReferenceIssue("$.roots", "exactly one root for every declared surface");
  }
  const childrenByNode = new Map<string, readonly JsonValue[]>();
  const ownedChildren = new Set<string>();
  const actionIds = new Set<string>();
  for (let index = 0; index < nodes.length; index += 1) {
    const node = asJsonObject(nodes[index]);
    const id = stringField(node, "id");
    const kind = stringField(node, "kind");
    const props = asJsonObject(node?.props);
    const propsKind = stringField(props, "kind");
    const children = asJsonArray(node?.children);
    const bindings = asJsonArray(node?.bindings);
    if (
      id === null ||
      kind === null ||
      propsKind === null ||
      children === null ||
      bindings === null
    ) {
      return internalShapeIssue(`$.nodes[${index}]`);
    }
    if (!primitiveKindsAgree(kind, propsKind)) {
      return crossReferenceIssue(
        `$.nodes[${index}].props.kind`,
        "properties matching the primitive kind",
      );
    }
    const portalTarget = node?.portalTarget;
    if (kind === "Portal") {
      if (typeof portalTarget !== "string" || !surfaceIds.ids.has(portalTarget)) {
        return crossReferenceIssue(
          `$.nodes[${index}].portalTarget`,
          "an existing portal surface target",
        );
      }
    } else if (portalTarget !== null) {
      return crossReferenceIssue(`$.nodes[${index}].portalTarget`, "null outside a Portal node");
    }
    const anchorId = node?.anchorId;
    if (anchorId !== undefined) {
      if (kind !== "Overlay" || typeof anchorId !== "string" || !nodeIds.ids.has(anchorId)) {
        return crossReferenceIssue(
          `$.nodes[${index}].anchorId`,
          "an existing anchor node declared on an Overlay",
        );
      }
    }
    childrenByNode.set(id, children);
    for (const child of children) {
      if (typeof child !== "string" || !nodeIds.ids.has(child) || ownedChildren.has(child)) {
        return crossReferenceIssue(
          `$.nodes[${index}].children`,
          "existing uniquely owned child nodes",
        );
      }
      ownedChildren.add(child);
    }
    const semantics = asJsonObject(node?.semantics);
    if (semantics !== null) {
      const relationships = asJsonArray(semantics.relationships);
      if (relationships === null) return internalShapeIssue(`$.nodes[${index}].semantics`);
      for (const relationship of relationships) {
        if (typeof relationship !== "string" || !nodeIds.ids.has(relationship)) {
          return crossReferenceIssue(
            `$.nodes[${index}].semantics.relationships`,
            "existing semantic node relationships",
          );
        }
      }
    }
    for (let bindingIndex = 0; bindingIndex < bindings.length; bindingIndex += 1) {
      const binding = asJsonObject(bindings[bindingIndex]);
      const actionId = stringField(binding, "actionId");
      if (actionId === null || actionIds.has(actionId)) {
        return crossReferenceIssue(
          `$.nodes[${index}].bindings[${bindingIndex}].actionId`,
          "a globally unique action ID",
        );
      }
      actionIds.add(actionId);
    }
  }
  const cycleIssue = detectGraphCycle(childrenByNode, "$.nodes");
  if (cycleIssue !== null) return cycleIssue;
  for (const rootNodeId of rootedNodeIds) {
    if (ownedChildren.has(rootNodeId))
      return crossReferenceIssue("$.roots", "root nodes without a parent owner");
  }
  if (ownedChildren.size + rootedNodeIds.size !== nodeIds.ids.size) {
    return crossReferenceIssue("$.nodes", "every node reachable from one surface root");
  }
  return null;
}

export function validateSemanticSnapshot(value: JsonValue): ValidationIssue | null {
  const snapshot = asJsonObject(value);
  const nodes = asJsonArray(snapshot?.nodes);
  const trace = asJsonArray(snapshot?.trace);
  if (snapshot === null || nodes === null || trace === null) return internalShapeIssue("$");
  const nodeIds = collectUniqueIds(nodes, "$.nodes");
  if (nodeIds.issue !== null) return nodeIds.issue;
  const childrenByNode = new Map<string, readonly JsonValue[]>();
  const actionsByNode = new Map<string, Set<string>>();
  for (let index = 0; index < nodes.length; index += 1) {
    const node = asJsonObject(nodes[index]);
    const id = stringField(node, "id");
    const parentId = node?.parentId;
    const actionIds = asJsonArray(node?.actionIds);
    if (id === null || actionIds === null) return internalShapeIssue(`$.nodes[${index}]`);
    if (parentId !== null && (typeof parentId !== "string" || !nodeIds.ids.has(parentId))) {
      return crossReferenceIssue(`$.nodes[${index}].parentId`, "an existing semantic parent node");
    }
    childrenByNode.set(id, []);
    const actionSet = new Set<string>();
    for (const actionId of actionIds) {
      if (typeof actionId === "string") actionSet.add(actionId);
    }
    actionsByNode.set(id, actionSet);
  }
  for (const nodeValue of nodes) {
    const node = asJsonObject(nodeValue);
    const id = stringField(node, "id");
    const parentId = node?.parentId;
    if (id === null || typeof parentId !== "string") continue;
    const children = childrenByNode.get(parentId);
    if (children === undefined) return internalShapeIssue("$.nodes");
    childrenByNode.set(parentId, [...children, id]);
  }
  const cycleIssue = detectGraphCycle(childrenByNode, "$.nodes");
  if (cycleIssue !== null) return cycleIssue;
  const focused = snapshot.focusedNodeId;
  if (focused !== null && (typeof focused !== "string" || !nodeIds.ids.has(focused))) {
    return crossReferenceIssue("$.focusedNodeId", "an existing semantic node");
  }
  const selected = asJsonArray(snapshot.selectedNodeIds);
  if (selected === null) return internalShapeIssue("$.selectedNodeIds");
  for (const selectedId of selected) {
    if (typeof selectedId !== "string" || !nodeIds.ids.has(selectedId)) {
      return crossReferenceIssue("$.selectedNodeIds", "existing semantic nodes");
    }
  }
  let previousSequence = -1n;
  for (let index = 0; index < trace.length; index += 1) {
    const event = asJsonObject(trace[index]);
    const sequence = uint64Field(event, "sequence");
    if (sequence === null || event === null) return internalShapeIssue(`$.trace[${index}]`);
    if (sequence <= previousSequence) return orderedIssue(`$.trace[${index}].sequence`);
    previousSequence = sequence;
    if (event.kind === "keyboard" || event.kind === "pointer" || event.kind === "action") {
      const targetId = stringField(event, "targetId");
      if (targetId === null || !nodeIds.ids.has(targetId)) {
        return crossReferenceIssue(
          `$.trace[${index}].targetId`,
          "an existing semantic target node",
        );
      }
      if (event.kind !== "action") continue;
      const actionId = stringField(event, "actionId");
      if (actionId === null || !actionsByNode.get(targetId)?.has(actionId)) {
        return crossReferenceIssue(
          `$.trace[${index}].actionId`,
          "an action declared by the target node",
        );
      }
    }
  }
  return null;
}

export function validateCellFrame(value: JsonValue): ValidationIssue | null {
  const frame = asJsonObject(value);
  const columns = numberField(frame, "columns");
  const rows = numberField(frame, "rows");
  const cells = asJsonArray(frame?.cells);
  const spans = asJsonArray(frame?.spans);
  const styles = asJsonArray(frame?.styles);
  const links = asJsonArray(frame?.links);
  if (
    frame === null ||
    columns === null ||
    rows === null ||
    cells === null ||
    spans === null ||
    styles === null ||
    links === null
  ) {
    return internalShapeIssue("$");
  }
  if (columns * rows !== cells.length) {
    return crossReferenceIssue("$.cells", "exactly rows multiplied by columns row-major cells");
  }
  const styleIds = collectUniqueIds(styles, "$.styles");
  if (styleIds.issue !== null) return styleIds.issue;
  const linkIds = collectUniqueIds(links, "$.links");
  if (linkIds.issue !== null) return linkIds.issue;
  const spanIds = collectUniqueIds(spans, "$.spans");
  if (spanIds.issue !== null) return spanIds.issue;
  const occupiedBy: (string | null)[] = [];
  for (let index = 0; index < cells.length; index += 1) occupiedBy.push(null);
  for (let index = 0; index < spans.length; index += 1) {
    const span = asJsonObject(spans[index]);
    const id = stringField(span, "id");
    const row = numberField(span, "row");
    const start = numberField(span, "startColumn");
    const width = numberField(span, "width");
    const styleId = stringField(span, "styleId");
    const linkId = span?.linkId;
    const sourceStart = span?.sourceStart;
    const sourceEnd = span?.sourceEnd;
    if (id === null || row === null || start === null || width === null || styleId === null) {
      return internalShapeIssue(`$.spans[${index}]`);
    }
    if (row >= rows || start + width > columns || !styleIds.ids.has(styleId)) {
      return crossReferenceIssue(`$.spans[${index}]`, "a bounded span with an existing style");
    }
    if (linkId !== null && (typeof linkId !== "string" || !linkIds.ids.has(linkId))) {
      return crossReferenceIssue(`$.spans[${index}].linkId`, "an existing link or null");
    }
    if (
      (sourceStart === null) !== (sourceEnd === null) ||
      (typeof sourceStart === "number" && typeof sourceEnd === "number" && sourceStart > sourceEnd)
    ) {
      return crossReferenceIssue(`$.spans[${index}]`, "ordered paired source offsets");
    }
    const headIndex: number = row * columns + start;
    for (let offset = 0; offset < width; offset += 1) {
      const cellIndex = headIndex + offset;
      if (occupiedBy[cellIndex] !== null) {
        return crossReferenceIssue(
          `$.spans[${index}]`,
          "nonoverlapping spans with one exact owner per occupied cell",
        );
      }
      occupiedBy[cellIndex] = id;
      const cell = asJsonObject(cells[cellIndex]);
      if (offset === 0) {
        if (cell?.kind !== "head" || cell.spanId !== id) {
          return crossReferenceIssue(`$.cells[${cellIndex}]`, "the owner span head cell");
        }
      } else {
        const headOffset = numberField(cell, "headOffset");
        if (
          cell?.kind !== "continuation" ||
          cell.spanId !== id ||
          headOffset !== offset ||
          headOffset < 1 ||
          headOffset >= width
        ) {
          return crossReferenceIssue(
            `$.cells[${cellIndex}]`,
            "a continuation at offset 1 through owner width minus one",
          );
        }
      }
    }
  }
  for (let index = 0; index < cells.length; index += 1) {
    const cell = asJsonObject(cells[index]);
    if (cell === null) return internalShapeIssue(`$.cells[${index}]`);
    const owner = occupiedBy[index];
    if (owner === null) {
      if (cell.kind !== "empty") {
        return crossReferenceIssue(
          `$.cells[${index}]`,
          "an empty cell outside every declared owner span",
        );
      }
      const styleId = stringField(cell, "styleId");
      const linkId = cell.linkId;
      if (styleId === null || !styleIds.ids.has(styleId)) {
        return crossReferenceIssue(`$.cells[${index}].styleId`, "an existing cell style");
      }
      if (linkId !== null && (typeof linkId !== "string" || !linkIds.ids.has(linkId))) {
        return crossReferenceIssue(`$.cells[${index}].linkId`, "an existing cell link or null");
      }
    } else {
      const spanId = stringField(cell, "spanId");
      if (cell.kind === "empty" || spanId !== owner || !spanIds.ids.has(owner)) {
        return crossReferenceIssue(
          `$.cells[${index}]`,
          "the exact head or continuation declared by its owner span",
        );
      }
    }
  }
  const cursor = asJsonObject(frame.cursor);
  if (cursor !== null) {
    const column = numberField(cursor, "column");
    const row = numberField(cursor, "row");
    if (column === null || row === null || column >= columns || row >= rows) {
      return crossReferenceIssue("$.cursor", "a cursor inside the nonempty frame viewport");
    }
  }
  return null;
}
