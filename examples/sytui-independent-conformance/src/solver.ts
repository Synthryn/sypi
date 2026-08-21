import {
  asArray,
  asObject,
  booleanValue,
  canonicalJson,
  numberValue,
  optional,
  required,
  sha256Canonical,
  stringValue,
  type JsonObject,
  type JsonValue,
} from "./json.js";

const UINT64 = /^(0|[1-9][0-9]{0,19})$/u;
const HASH = /^[a-f0-9]{64}$/u;
const IDENTIFIER = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const LAYOUT_KINDS = new Set(["cells", "percent", "fraction", "auto"]);
const DIRECTIONS = new Set(["row", "column"]);
const RECOVERY_OUTCOMES = new Set([
  "closed",
  "completed",
  "desynchronized",
  "failed",
  "unavailable",
]);

export interface CorpusReport {
  readonly semantic: readonly VectorResult[];
  readonly layout: readonly VectorResult[];
  readonly frames: readonly VectorResult[];
  readonly transactions: readonly VectorResult[];
  readonly fixtureIdentity: string;
}

export interface RecoveryReport {
  readonly scenarios: readonly RecoveryResult[];
  readonly fixtureIdentity: string;
}

export interface VectorResult {
  readonly id: string;
  readonly status: "agreed" | "mismatch";
  readonly reason: string | null;
  readonly output: JsonValue;
}

export interface RecoveryResult {
  readonly id: string;
  readonly status: "agreed" | "refused";
  readonly expectedOutcome: string;
  readonly actualOutcome: string;
  readonly state: JsonObject;
  readonly parity: "paired-command" | "not-applicable";
  readonly reason: string | null;
}

export function solveSemanticCorpus(fixture: JsonValue): readonly VectorResult[] {
  const root = asEnvelope(fixture, "semantic fixture", "semantic-snapshots");
  return asArray(required(root, "cases", "semantic fixture"), "semantic cases").map(
    (entry, index) => {
      const vector = asObject(entry, `semantic case ${index}`);
      const id = stringValue(
        required(vector, "id", `semantic case ${index}`),
        `semantic case ${index} id`,
      );
      try {
        const snapshot = asObject(
          required(vector, "snapshot", `semantic case ${id}`),
          `semantic snapshot ${id}`,
        );
        const currentGenerationValue = optional(vector, "currentGeneration");
        const currentGeneration =
          currentGenerationValue === undefined
            ? undefined
            : decimalId(currentGenerationValue, `semantic current generation ${id}`);
        const output = solveSemanticSnapshot(snapshot, currentGeneration);
        const expected = asObject(
          required(vector, "expected", `semantic case ${id}`),
          `semantic expected ${id}`,
        );
        const expectedStatus = stringValue(
          required(expected, "status", `semantic expected ${id}`),
          "expected status",
        );
        const expectedReason = optional(expected, "reason");
        const expectedReasonText =
          expectedReason === undefined || expectedReason === null
            ? null
            : stringValue(expectedReason, `semantic expected ${id} reason`);
        const status: VectorResult["status"] =
          output.status === expectedStatus && output.reason === expectedReasonText
            ? "agreed"
            : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : "expected semantic outcome differs",
          output,
        };
      } catch (cause: unknown) {
        const expected = optional(vector, "expected");
        const expectedObject =
          expected === undefined ? null : asObject(expected, `semantic expected ${id}`);
        const expectedStatus =
          expectedObject === null
            ? "refused"
            : stringValue(
                required(expectedObject, "status", `semantic expected ${id}`),
                "expected status",
              );
        const expectedReason = expectedObject === null ? null : optional(expectedObject, "reason");
        const expectedReasonText =
          expectedReason === undefined || expectedReason === null
            ? null
            : stringValue(expectedReason, `semantic expected ${id} reason`);
        const reason = errorMessage(cause);
        const status: VectorResult["status"] =
          expectedStatus === "refused" &&
          expectedReasonText !== null &&
          reason.startsWith(expectedReasonText)
            ? "agreed"
            : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : reason,
          output: { status: "refused", reason },
        };
      }
    },
  );
}

interface SemanticOutput extends JsonObject {
  readonly status: "accepted" | "refused";
  readonly reason: string | null;
  readonly revision: string | null;
  readonly nodeCount: number;
  readonly surfaceCount: number;
  readonly actionCount: number;
}

function solveSemanticSnapshot(snapshot: JsonObject, currentGeneration?: string): SemanticOutput {
  const spec = asObject(required(snapshot, "spec", "scene snapshot"), "scene spec");
  if (stringValue(required(spec, "contractId", "scene spec"), "scene contract") !== "sytui.core") {
    throw new Error("SYTUI_CONTRACT_ID_UNSUPPORTED");
  }
  const revision = stringValue(required(spec, "revision", "scene spec"), "scene revision");
  if (revision !== "0.2") throw new Error("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
  const sessionGeneration = decimalId(
    required(snapshot, "sessionGeneration", "scene snapshot"),
    "session generation",
  );
  if (currentGeneration !== undefined && sessionGeneration !== currentGeneration) {
    throw new Error("SYTUI_STALE_GENERATION");
  }
  const baseRevisionValue = required(snapshot, "baseRevision", "scene snapshot");
  const baseRevision =
    baseRevisionValue === null ? null : decimalId(baseRevisionValue, "base revision");
  const sceneRevision = decimalId(
    required(snapshot, "revision", "scene snapshot"),
    "scene revision",
  );
  if (baseRevision !== null && BigInt(baseRevision) >= BigInt(sceneRevision)) {
    throw new Error("SYTUI_STALE_REVISION");
  }

  const surfaces = asArray(required(snapshot, "surfaces", "scene snapshot"), "scene surfaces");
  const roots = asArray(required(snapshot, "roots", "scene snapshot"), "scene roots");
  const nodes = asArray(required(snapshot, "nodes", "scene snapshot"), "scene nodes");
  if (surfaces.length === 0 || roots.length === 0 || nodes.length === 0) {
    throw new Error("SYTUI_EMPTY_SCENE");
  }
  const surfaceIds = uniqueIds(surfaces, "scene surface");
  const nodeIds = uniqueIds(nodes, "scene node");
  const rootPairs = roots.map((entry, index) => {
    const root = asObject(entry, `scene root ${index}`);
    const surfaceId = decimalId(required(root, "surfaceId", `scene root ${index}`), "root surface");
    const nodeId = decimalId(required(root, "nodeId", `scene root ${index}`), "root node");
    if (!surfaceIds.has(surfaceId)) throw new Error("SYTUI_ROOT_SURFACE_MISSING");
    if (!nodeIds.has(nodeId)) throw new Error("SYTUI_ROOT_NODE_MISSING");
    return `${surfaceId}:${nodeId}`;
  });
  if (new Set(rootPairs).size !== rootPairs.length) throw new Error("SYTUI_DUPLICATE_ROOT");

  let actionCount = 0;
  for (const [index, entry] of nodes.entries()) {
    const node = asObject(entry, `scene node ${index}`);
    const children = asArray(
      required(node, "children", `scene node ${index}`),
      `scene node ${index} children`,
    );
    for (const [childIndex, child] of children.entries()) {
      const childId = decimalId(child, `scene node ${index} child ${childIndex}`);
      if (!nodeIds.has(childId)) throw new Error("SYTUI_CHILD_NODE_MISSING");
    }
    const semantics = required(node, "semantics", `scene node ${index}`);
    if (semantics !== null) {
      const semantic = asObject(semantics, `scene node ${index} semantics`);
      const state = asObject(required(semantic, "state", "semantic state"), "semantic state");
      booleanValue(required(state, "disabled", "semantic state"), "semantic disabled");
    }
    const bindings = asArray(
      required(node, "bindings", `scene node ${index}`),
      `scene node ${index} bindings`,
    );
    actionCount += bindings.length;
    for (const [bindingIndex, bindingEntry] of bindings.entries()) {
      const binding = asObject(bindingEntry, `binding ${index}/${bindingIndex}`);
      const commandId = stringValue(required(binding, "commandId", "action binding"), "command ID");
      if (!IDENTIFIER.test(commandId)) throw new Error("SYTUI_ACTION_IDENTIFIER_INVALID");
      const keyboard = asArray(
        required(binding, "keyboardRoutes", "action binding"),
        "keyboard routes",
      );
      const pointer = asArray(
        required(binding, "pointerRoutes", "action binding"),
        "pointer routes",
      );
      if (keyboard.length === 0 || pointer.length === 0)
        throw new Error("SYTUI_INPUT_ROUTE_MISSING");
    }
  }
  return {
    status: "accepted",
    reason: null,
    revision: sceneRevision,
    nodeCount: nodes.length,
    surfaceCount: surfaces.length,
    actionCount,
  };
}

function uniqueIds(values: readonly JsonValue[], label: string): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [index, entry] of values.entries()) {
    const object = asObject(entry, `${label} ${index}`);
    const id = decimalId(required(object, "id", `${label} ${index}`), `${label} id`);
    if (ids.has(id)) throw new Error("SYTUI_DUPLICATE_ID");
    ids.add(id);
  }
  return ids;
}

export function solveLayoutCorpus(fixture: JsonValue): readonly VectorResult[] {
  const root = asEnvelope(fixture, "layout fixture", "layout-vectors");
  return asArray(required(root, "vectors", "layout fixture"), "layout vectors").map(
    (entry, index) => {
      const vector = asObject(entry, `layout vector ${index}`);
      const id = stringValue(required(vector, "id", `layout vector ${index}`), "layout vector id");
      try {
        const output = solveLayoutVector(vector);
        const expected = asArray(
          required(vector, "expected", `layout vector ${id}`),
          `layout expected ${id}`,
        );
        const matches = canonicalJson(output) === canonicalJson(expected);
        const status: VectorResult["status"] = matches ? "agreed" : "mismatch";
        return {
          id,
          status,
          reason: matches ? null : "quantized layout differs from expected vector",
          output,
        };
      } catch (cause: unknown) {
        return {
          id,
          status: "mismatch",
          reason: errorMessage(cause),
          output: { status: "refused" },
        };
      }
    },
  );
}

interface Rational {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

interface LayoutItem {
  readonly id: string;
  readonly basis: JsonObject;
  readonly min: number;
  readonly max: number | null;
}

function solveLayoutVector(vector: JsonObject): JsonValue {
  const direction = stringValue(required(vector, "direction", "layout vector"), "layout direction");
  if (!DIRECTIONS.has(direction)) throw new Error("SYTUI_LAYOUT_DIRECTION_INVALID");
  const available = numberValue(required(vector, "available", "layout vector"), "layout available");
  if (available < 0) throw new Error("SYTUI_LAYOUT_AVAILABLE_INVALID");
  const items = asArray(required(vector, "items", "layout vector"), "layout items").map(
    (entry, index) => {
      const item = asObject(entry, `layout item ${index}`);
      const id = stringValue(required(item, "id", `layout item ${index}`), "layout item id");
      const basis = asObject(required(item, "basis", `layout item ${id}`), `layout basis ${id}`);
      const kind = stringValue(required(basis, "kind", `layout basis ${id}`), "layout basis kind");
      if (!LAYOUT_KINDS.has(kind)) throw new Error("SYTUI_LAYOUT_BASIS_INVALID");
      const minValue = optional(item, "min");
      const maxValue = optional(item, "max");
      const min = minValue === undefined ? 0 : numberValue(minValue, `layout min ${id}`);
      const max =
        maxValue === undefined || maxValue === null
          ? null
          : numberValue(maxValue, `layout max ${id}`);
      if (max !== null && max < min) throw new Error("SYTUI_LAYOUT_BOUNDS_INVALID");
      return { id, basis, min, max } satisfies LayoutItem;
    },
  );
  if (items.length === 0) throw new Error("SYTUI_LAYOUT_EMPTY");
  const bases = items.map((item) => basisRational(item.basis, available));
  const fractions = items.map((item) => item.basis.kind === "fraction");
  const fractionWeights = items.map((item) =>
    item.basis.kind === "fraction" ? positiveInteger(item.basis, "weight") : 0n,
  );
  const fixedTotal = sum(bases.filter((_value, index) => !fractions[index]));
  const fractionWeightTotal = fractionWeights.reduce((total, weight) => total + weight, 0n);
  const allocated = bases.map((basis, index) => {
    if (!fractions[index]) return basis;
    if (fractionWeightTotal === 0n) throw new Error("SYTUI_LAYOUT_FRACTION_WEIGHT_INVALID");
    const residual = rational(BigInt(available), 1n);
    const availableForFractions = subtract(residual, fixedTotal);
    return multiply(availableForFractions, rational(fractionWeights[index], fractionWeightTotal));
  });
  let constrained = allocated.map((value, index) =>
    clamp(value, items[index]?.min ?? 0, items[index]?.max ?? null),
  );
  const constrainedTotal = sum(constrained);
  if (compare(constrainedTotal, rational(BigInt(available), 1n)) !== 0) {
    const adjustment = subtract(rational(BigInt(available), 1n), constrainedTotal);
    const flexible = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.max === null || item.max > item.min);
    if (flexible.length === 0) throw new Error("SYTUI_LAYOUT_CONSTRAINTS_UNSATISFIED");
    const share = divide(adjustment, rational(BigInt(flexible.length), 1n));
    constrained = constrained.map((value, index) => {
      if (!flexible.some((candidate) => candidate.index === index)) return value;
      return clamp(add(value, share), items[index]?.min ?? 0, items[index]?.max ?? null);
    });
  }
  const edges: Rational[] = [rational(0n, 1n)];
  for (const width of constrained)
    edges.push(add(edges[edges.length - 1] ?? rational(0n, 1n), width));
  const quantizedEdges = edges.map(quantizeHalfEven);
  return items.map((item, index) => ({
    id: item.id,
    start: quantizedEdges[index] ?? 0,
    end: quantizedEdges[index + 1] ?? 0,
  }));
}

function basisRational(basis: JsonObject, available: number): Rational {
  const kind = stringValue(required(basis, "kind", "layout basis"), "layout basis kind");
  if (kind === "cells")
    return rational(BigInt(numberValue(required(basis, "value", "cell basis"), "cell basis")), 1n);
  if (kind === "percent") {
    const basisPoints = numberValue(
      required(basis, "basisPoints", "percent basis"),
      "percent basis",
    );
    return rational(BigInt(available) * BigInt(basisPoints), 10_000n);
  }
  if (kind === "fraction" || kind === "auto") return rational(0n, 1n);
  throw new Error("SYTUI_LAYOUT_BASIS_INVALID");
}

function positiveInteger(object: JsonObject, key: string): bigint {
  const value = BigInt(numberValue(required(object, key, "layout fraction"), `layout ${key}`));
  if (value <= 0n) throw new Error("SYTUI_LAYOUT_FRACTION_WEIGHT_INVALID");
  return value;
}

function rational(numerator: bigint, denominator: bigint): Rational {
  if (denominator <= 0n) throw new Error("SYTUI_LAYOUT_DENOMINATOR_INVALID");
  const divisor = gcd(numerator < 0n ? -numerator : numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function gcd(left: bigint, right: bigint): bigint {
  let a = left;
  let b = right;
  while (b !== 0n) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a === 0n ? 1n : a;
}

function add(left: Rational, right: Rational): Rational {
  return rational(
    left.numerator * right.denominator + right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}

function subtract(left: Rational, right: Rational): Rational {
  return rational(
    left.numerator * right.denominator - right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}

function multiply(left: Rational, right: Rational): Rational {
  return rational(left.numerator * right.numerator, left.denominator * right.denominator);
}

function divide(left: Rational, right: Rational): Rational {
  if (right.numerator === 0n) throw new Error("SYTUI_LAYOUT_DIVISION_BY_ZERO");
  return rational(left.numerator * right.denominator, left.denominator * right.numerator);
}

function sum(values: readonly Rational[]): Rational {
  return values.reduce((total, value) => add(total, value), rational(0n, 1n));
}

function compare(left: Rational, right: Rational): number {
  const difference = left.numerator * right.denominator - right.numerator * left.denominator;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

function clamp(value: Rational, min: number, max: number | null): Rational {
  const minimum = rational(BigInt(min), 1n);
  if (compare(value, minimum) < 0) return minimum;
  if (max !== null) {
    const maximum = rational(BigInt(max), 1n);
    if (compare(value, maximum) > 0) return maximum;
  }
  return value;
}

function quantizeHalfEven(value: Rational): number {
  const quotient = value.numerator / value.denominator;
  const remainder = value.numerator % value.denominator;
  if (remainder < 0n) throw new Error("SYTUI_LAYOUT_NEGATIVE_EDGE");
  const doubled = remainder * 2n;
  const rounded =
    doubled < value.denominator
      ? quotient
      : doubled > value.denominator
        ? quotient + 1n
        : quotient % 2n === 0n
          ? quotient
          : quotient + 1n;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("SYTUI_LAYOUT_COORDINATE_OVERFLOW");
  return Number(rounded);
}

export function solveCellFrameCorpus(fixture: JsonValue): readonly VectorResult[] {
  const root = asEnvelope(fixture, "CellFrame fixture", "cell-frames");
  return asArray(required(root, "frames", "CellFrame fixture"), "CellFrame frames").map(
    (entry, index) => {
      const vector = asObject(entry, `CellFrame vector ${index}`);
      const id = stringValue(
        required(vector, "id", `CellFrame vector ${index}`),
        "CellFrame vector id",
      );
      try {
        const frame = asObject(
          required(vector, "frame", `CellFrame vector ${id}`),
          `CellFrame ${id}`,
        );
        const output = validateCellFrame(frame);
        const expected = asObject(
          required(vector, "expected", `CellFrame vector ${id}`),
          `CellFrame expected ${id}`,
        );
        const expectedStatus = stringValue(
          required(expected, "status", `CellFrame expected ${id}`),
          "CellFrame expected status",
        );
        const status: VectorResult["status"] =
          output.status === expectedStatus ? "agreed" : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : "CellFrame outcome differs",
          output,
        };
      } catch (cause: unknown) {
        const expected = asObject(
          required(vector, "expected", `CellFrame vector ${id}`),
          `CellFrame expected ${id}`,
        );
        const expectedStatus = stringValue(
          required(expected, "status", `CellFrame expected ${id}`),
          "CellFrame expected status",
        );
        const reason = errorMessage(cause);
        const status: VectorResult["status"] = expectedStatus === "refused" ? "agreed" : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : reason,
          output: { status: "refused", reason },
        };
      }
    },
  );
}

function validateCellFrame(frame: JsonObject): JsonObject {
  const spec = asObject(required(frame, "spec", "CellFrame"), "CellFrame spec");
  if (
    stringValue(required(spec, "contractId", "CellFrame spec"), "CellFrame contract") !==
    "CellFrame"
  ) {
    throw new Error("SYTUI_CELLFRAME_CONTRACT_UNSUPPORTED");
  }
  if (stringValue(required(spec, "revision", "CellFrame spec"), "CellFrame revision") !== "0.2") {
    throw new Error("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
  }
  const columns = numberValue(required(frame, "columns", "CellFrame"), "CellFrame columns");
  const rows = numberValue(required(frame, "rows", "CellFrame"), "CellFrame rows");
  decimalId(required(frame, "frameId", "CellFrame"), "CellFrame frame ID");
  decimalId(required(frame, "sceneRevision", "CellFrame"), "CellFrame scene revision");
  const cells = asArray(required(frame, "cells", "CellFrame"), "CellFrame cells");
  if (cells.length !== columns * rows) throw new Error("SYTUI_CELLFRAME_CELL_COUNT");
  const styles = asArray(required(frame, "styles", "CellFrame"), "CellFrame styles");
  const links = asArray(required(frame, "links", "CellFrame"), "CellFrame links");
  const spans = asArray(required(frame, "spans", "CellFrame"), "CellFrame spans");
  const styleIds = uniqueIds(styles, "CellFrame style");
  if (!styleIds.has("0")) throw new Error("SYTUI_CELLFRAME_DEFAULT_STYLE_MISSING");
  const linkIds = uniqueIds(links, "CellFrame link");
  const spanIds = new Set<string>();
  const occupied = new Set<number>();
  for (const [index, entry] of spans.entries()) {
    const span = asObject(entry, `CellFrame span ${index}`);
    const spanId = decimalId(required(span, "id", `CellFrame span ${index}`), "CellFrame span ID");
    if (spanIds.has(spanId)) throw new Error("SYTUI_CELLFRAME_DUPLICATE_SPAN");
    spanIds.add(spanId);
    const row = numberValue(required(span, "row", `CellFrame span ${index}`), "CellFrame span row");
    const start = numberValue(
      required(span, "startColumn", `CellFrame span ${index}`),
      "CellFrame span start",
    );
    const width = numberValue(
      required(span, "width", `CellFrame span ${index}`),
      "CellFrame span width",
    );
    if (width < 1 || row >= rows || start >= columns || width > columns - start) {
      throw new Error("SYTUI_CELLFRAME_SPAN_BOUNDS");
    }
    const styleId = decimalId(
      required(span, "styleId", `CellFrame span ${index}`),
      "CellFrame span style",
    );
    if (!styleIds.has(styleId)) throw new Error("SYTUI_CELLFRAME_STYLE_MISSING");
    const linkId = required(span, "linkId", `CellFrame span ${index}`);
    if (linkId !== null && !linkIds.has(decimalId(linkId, "CellFrame span link"))) {
      throw new Error("SYTUI_CELLFRAME_LINK_MISSING");
    }
    for (let offset = 0; offset < width; offset += 1) {
      const cellIndex = row * columns + start + offset;
      if (occupied.has(cellIndex)) throw new Error("SYTUI_CELLFRAME_SPAN_OVERLAP");
      occupied.add(cellIndex);
      const cell = asObject(cells[cellIndex] ?? {}, `CellFrame cell ${cellIndex}`);
      const kind = stringValue(
        required(cell, "kind", `CellFrame cell ${cellIndex}`),
        "CellFrame cell kind",
      );
      if (offset === 0 && kind !== "head") throw new Error("SYTUI_CELLFRAME_HEAD_MISSING");
      if (offset > 0 && kind !== "continuation")
        throw new Error("SYTUI_CELLFRAME_CONTINUATION_MISSING");
      const cellSpanId = decimalId(
        required(cell, "spanId", `CellFrame cell ${cellIndex}`),
        "CellFrame cell span",
      );
      if (cellSpanId !== spanId) throw new Error("SYTUI_CELLFRAME_SPAN_REFERENCE");
      if (
        offset > 0 &&
        numberValue(
          required(cell, "headOffset", `CellFrame cell ${cellIndex}`),
          "CellFrame head offset",
        ) !== offset
      ) {
        throw new Error("SYTUI_CELLFRAME_HEAD_OFFSET");
      }
    }
  }
  for (const [index, entry] of cells.entries()) {
    const cell = asObject(entry, `CellFrame cell ${index}`);
    const kind = stringValue(
      required(cell, "kind", `CellFrame cell ${index}`),
      "CellFrame cell kind",
    );
    if (kind === "empty") {
      decimalId(
        required(cell, "styleId", `CellFrame empty cell ${index}`),
        "CellFrame empty style",
      );
      const linkId = required(cell, "linkId", `CellFrame empty cell ${index}`);
      if (linkId !== null && !linkIds.has(decimalId(linkId, "CellFrame empty link"))) {
        throw new Error("SYTUI_CELLFRAME_LINK_MISSING");
      }
    } else if (kind === "head" || kind === "continuation") {
      const spanId = decimalId(
        required(cell, "spanId", `CellFrame cell ${index}`),
        "CellFrame cell span",
      );
      if (!spanIds.has(spanId)) throw new Error("SYTUI_CELLFRAME_SPAN_REFERENCE");
      if (kind === "continuation") {
        const headOffset = numberValue(
          required(cell, "headOffset", `CellFrame cell ${index}`),
          "CellFrame head offset",
        );
        if (headOffset < 1) throw new Error("SYTUI_CELLFRAME_HEAD_OFFSET");
      }
    } else {
      throw new Error("SYTUI_CELLFRAME_CELL_KIND");
    }
  }
  const cursor = required(frame, "cursor", "CellFrame");
  if (cursor !== null) {
    const cursorObject = asObject(cursor, "CellFrame cursor");
    const column = numberValue(
      required(cursorObject, "column", "CellFrame cursor"),
      "cursor column",
    );
    const row = numberValue(required(cursorObject, "row", "CellFrame cursor"), "cursor row");
    if (column >= columns || row >= rows) throw new Error("SYTUI_CELLFRAME_CURSOR_BOUNDS");
    booleanValue(required(cursorObject, "visible", "CellFrame cursor"), "cursor visibility");
  }
  const unicodeHash = stringValue(
    required(frame, "unicodeProfileHash", "CellFrame"),
    "Unicode profile hash",
  );
  const themeHash = stringValue(
    required(frame, "themeProfileHash", "CellFrame"),
    "theme profile hash",
  );
  if (!HASH.test(unicodeHash) || !HASH.test(themeHash))
    throw new Error("SYTUI_CELLFRAME_PROFILE_HASH");
  const frameHash = stringValue(required(frame, "frameHash", "CellFrame"), "CellFrame hash");
  if (!HASH.test(frameHash)) throw new Error("SYTUI_CELLFRAME_HASH");
  return {
    status: "accepted",
    columns,
    rows,
    spanCount: spans.length,
    occupiedCells: occupied.size,
  };
}

export function solveTransactionCorpus(fixture: JsonValue): readonly VectorResult[] {
  const root = asEnvelope(fixture, "transaction fixture", "transactions");
  return asArray(required(root, "transactions", "transaction fixture"), "transactions").map(
    (entry, index) => {
      const vector = asObject(entry, `transaction vector ${index}`);
      const id = stringValue(
        required(vector, "id", `transaction vector ${index}`),
        "transaction vector id",
      );
      try {
        const transaction = asObject(
          required(vector, "transaction", `transaction vector ${id}`),
          `transaction ${id}`,
        );
        const output = validateTransaction(transaction);
        const expected = asObject(
          required(vector, "expected", `transaction vector ${id}`),
          `transaction expected ${id}`,
        );
        const expectedStatus = stringValue(
          required(expected, "status", `transaction expected ${id}`),
          "transaction expected status",
        );
        const status: VectorResult["status"] =
          output.status === expectedStatus ? "agreed" : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : "transaction outcome differs",
          output,
        };
      } catch (cause: unknown) {
        const expected = asObject(
          required(vector, "expected", `transaction vector ${id}`),
          `transaction expected ${id}`,
        );
        const expectedStatus = stringValue(
          required(expected, "status", `transaction expected ${id}`),
          "transaction expected status",
        );
        const reason = errorMessage(cause);
        const status: VectorResult["status"] = expectedStatus === "refused" ? "agreed" : "mismatch";
        return {
          id,
          status,
          reason: status === "agreed" ? null : reason,
          output: { status: "refused", reason },
        };
      }
    },
  );
}

function validateTransaction(transaction: JsonObject): JsonObject {
  const spec = asObject(required(transaction, "spec", "TerminalTransaction"), "transaction spec");
  if (
    stringValue(required(spec, "contractId", "transaction spec"), "transaction contract") !==
    "TerminalTransaction"
  ) {
    throw new Error("SYTUI_TRANSACTION_CONTRACT_UNSUPPORTED");
  }
  if (
    stringValue(required(spec, "revision", "transaction spec"), "transaction revision") !== "0.2"
  ) {
    throw new Error("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
  }
  const targetFrameId = decimalId(
    required(transaction, "targetFrameId", "transaction"),
    "target frame ID",
  );
  const baseline = required(transaction, "baselineFrameId", "transaction");
  if (baseline !== null) decimalId(baseline, "baseline frame ID");
  const operations = asArray(
    required(transaction, "operations", "transaction"),
    "transaction operations",
  );
  const encodedBase64 = stringValue(
    required(transaction, "encodedBase64", "transaction"),
    "transaction bytes",
  );
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encodedBase64)) {
    throw new Error("SYTUI_TRANSACTION_BASE64_INVALID");
  }
  const bytes = Buffer.from(encodedBase64, "base64");
  const boundaries = asArray(
    required(transaction, "writeBoundaries", "transaction"),
    "write boundaries",
  ).map((entry, index) => numberValue(entry, `write boundary ${index}`));
  let previous = 0;
  for (const boundary of boundaries) {
    if (boundary < previous || boundary > bytes.byteLength)
      throw new Error("SYTUI_TRANSACTION_BOUNDARY_INVALID");
    previous = boundary;
  }
  const acceptedByteOffset = numberValue(
    required(transaction, "acceptedByteOffset", "transaction"),
    "accepted byte offset",
  );
  if (acceptedByteOffset > bytes.byteLength) throw new Error("SYTUI_TRANSACTION_OFFSET_INVALID");
  const writerState = stringValue(
    required(transaction, "writerState", "transaction"),
    "writer state",
  );
  const recoveryState = stringValue(
    required(transaction, "recoveryState", "transaction"),
    "recovery state",
  );
  const outcome = stringValue(
    required(transaction, "outcome", "transaction"),
    "transaction outcome",
  );
  if (writerState === "desynchronized" && recoveryState !== "full-frame-required") {
    throw new Error("SYTUI_TRANSACTION_RECOVERY_MISMATCH");
  }
  if (outcome === "desynchronized" && writerState !== "desynchronized") {
    throw new Error("SYTUI_TRANSACTION_WRITER_MISMATCH");
  }
  if (outcome === "completed" && acceptedByteOffset !== bytes.byteLength) {
    throw new Error("SYTUI_TRANSACTION_COMPLETION_OFFSET");
  }
  return {
    status: "accepted",
    targetFrameId,
    operationCount: operations.length,
    byteLength: bytes.byteLength,
    acceptedByteOffset,
    writerState,
    recoveryState,
    outcome,
  };
}

export function solveRecoveryCorpus(fixture: JsonValue): RecoveryReport {
  const root = asEnvelope(fixture, "recovery fixture", "recovery-traces");
  const scenarios = asArray(
    required(root, "scenarios", "recovery fixture"),
    "recovery scenarios",
  ).map((entry, index) => {
    const scenario = asObject(entry, `recovery scenario ${index}`);
    const id = stringValue(
      required(scenario, "scenarioId", `recovery scenario ${index}`),
      "scenario ID",
    );
    const spec = asObject(required(scenario, "spec", `recovery scenario ${id}`), "recovery spec");
    if (
      stringValue(required(spec, "contractId", "recovery spec"), "recovery contract") !==
      "scenarios"
    ) {
      throw new Error("SYTUI_RECOVERY_CONTRACT_UNSUPPORTED");
    }
    if (stringValue(required(spec, "revision", "recovery spec"), "recovery revision") !== "0.2") {
      throw new Error("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
    }
    const expectedOutcome = stringValue(
      required(scenario, "expectedOutcome", `recovery scenario ${id}`),
      "expected recovery outcome",
    );
    if (!RECOVERY_OUTCOMES.has(expectedOutcome)) throw new Error("SYTUI_RECOVERY_OUTCOME_INVALID");
    const events = asArray(
      required(scenario, "events", `recovery scenario ${id}`),
      `recovery events ${id}`,
    );
    let state: JsonObject = {
      baselineValid: true,
      phase: "active",
      recoveryState: "none",
      routeGeneration: "1",
      commandCount: 0,
      lastCommand: null,
    };
    const commandRoutes = new Map<string, Set<string>>();
    let lastSequence = -1n;
    for (const [eventIndex, eventEntry] of events.entries()) {
      const event = asObject(eventEntry, `recovery event ${id}/${eventIndex}`);
      const sequence = BigInt(
        decimalId(required(event, "sequence", "recovery event"), "event sequence"),
      );
      if (sequence <= lastSequence) throw new Error("SYTUI_RECOVERY_SEQUENCE_ORDER");
      lastSequence = sequence;
      decimalId(required(event, "virtualTimeMicros", "recovery event"), "event virtual time");
      const kind = stringValue(required(event, "kind", "recovery event"), "event kind");
      if (kind === "input") {
        const inputId = stringValue(required(event, "inputId", "input event"), "input ID");
        const route = stringValue(required(event, "route", "input route"), "input route");
        const commandId = stringValue(
          required(event, "commandId", "input command"),
          "input command",
        );
        if (!IDENTIFIER.test(inputId) || !IDENTIFIER.test(commandId)) {
          throw new Error("SYTUI_INPUT_IDENTIFIER_INVALID");
        }
        if (route !== "keyboard" && route !== "pointer")
          throw new Error("SYTUI_INPUT_ROUTE_INVALID");
        const routes = commandRoutes.get(commandId) ?? new Set<string>();
        routes.add(route);
        commandRoutes.set(commandId, routes);
        state = {
          ...state,
          commandCount: numberValue(state.commandCount, "command count") + 1,
          lastCommand: commandId,
        };
      } else if (kind === "resize") {
        const columns = numberValue(required(event, "columns", "resize columns"), "resize columns");
        const rows = numberValue(required(event, "rows", "resize rows"), "resize rows");
        const routeGeneration = decimalId(
          required(event, "routeGeneration", "resize route generation"),
          "route generation",
        );
        if (columns < 0 || rows < 0) throw new Error("SYTUI_RESIZE_DIMENSION_INVALID");
        state = {
          ...state,
          baselineValid: false,
          recoveryState: "full-frame-required",
          routeGeneration,
        };
      } else if (kind === "fault") {
        const faultId = stringValue(required(event, "faultId", "fault event"), "fault ID");
        const boundary = stringValue(
          required(event, "boundary", "fault boundary"),
          "fault boundary",
        );
        const atOffset = required(event, "atOffset", "fault offset");
        if (!IDENTIFIER.test(faultId) || !IDENTIFIER.test(boundary)) {
          throw new Error("SYTUI_FAULT_IDENTIFIER_INVALID");
        }
        if (atOffset !== null) numberValue(atOffset, "fault offset");
        state = {
          ...state,
          baselineValid: false,
          phase: "desynchronized",
          recoveryState: "full-frame-required",
        };
      } else if (kind === "close") {
        const reason = stringValue(required(event, "reason", "close reason"), "close reason");
        if (reason !== "cancelled" && reason !== "failure" && reason !== "normal") {
          throw new Error("SYTUI_CLOSE_REASON_INVALID");
        }
        state = {
          ...state,
          phase: reason === "failure" ? "failed" : "closed",
          recoveryState: reason === "failure" ? "full-frame-required" : state.recoveryState,
        };
      } else if (kind === "output-capacity") {
        const bytes = numberValue(required(event, "bytes", "output capacity"), "output bytes");
        if (bytes < 0) throw new Error("SYTUI_OUTPUT_CAPACITY_INVALID");
      } else if (kind === "external-result") {
        const resultId = stringValue(required(event, "resultId", "external result"), "result ID");
        const outcome = stringValue(
          required(event, "outcome", "external result"),
          "result outcome",
        );
        if (!IDENTIFIER.test(resultId)) throw new Error("SYTUI_RESULT_IDENTIFIER_INVALID");
        if (!new Set(["cancelled", "completed", "failed", "unavailable"]).has(outcome)) {
          throw new Error("SYTUI_RESULT_OUTCOME_INVALID");
        }
        continue;
      } else {
        throw new Error(`SYTUI_RECOVERY_EVENT_UNSUPPORTED:${kind}`);
      }
    }
    const phase = stringValue(state.phase, "recovery phase");
    const actualOutcome =
      phase === "desynchronized"
        ? "desynchronized"
        : phase === "failed"
          ? "failed"
          : phase === "closed"
            ? "closed"
            : "completed";
    const status: RecoveryResult["status"] =
      actualOutcome === expectedOutcome ? "agreed" : "refused";
    const hasPairedCommand =
      commandRoutes.size > 0 && [...commandRoutes.values()].every((routes) => routes.size === 2);
    const parity: RecoveryResult["parity"] = hasPairedCommand ? "paired-command" : "not-applicable";
    return {
      id,
      status,
      expectedOutcome,
      actualOutcome,
      state,
      parity,
      reason: status === "agreed" ? null : "recovery outcome differs",
    };
  });
  return {
    scenarios,
    fixtureIdentity: sha256Canonical(fixture),
  };
}

export function corpusIdentity(fixtures: readonly JsonValue[]): string {
  return sha256Canonical(fixtures);
}

export function solveCorpus(
  fixtures: Readonly<{
    readonly semantic: JsonValue;
    readonly layout: JsonValue;
    readonly frames: JsonValue;
    readonly transactions: JsonValue;
  }>,
): CorpusReport {
  const all = [fixtures.semantic, fixtures.layout, fixtures.frames, fixtures.transactions];
  return {
    semantic: solveSemanticCorpus(fixtures.semantic),
    layout: solveLayoutCorpus(fixtures.layout),
    frames: solveCellFrameCorpus(fixtures.frames),
    transactions: solveTransactionCorpus(fixtures.transactions),
    fixtureIdentity: corpusIdentity(all),
  };
}

function asEnvelope(value: JsonValue, label: string, expectedKind: string): JsonObject {
  const root = asObject(value, label);
  if (stringValue(required(root, "format", label), `${label} format`) !== "sytui-independent-v0") {
    throw new Error("SYTUI_FIXTURE_FORMAT_UNSUPPORTED");
  }
  if (stringValue(required(root, "kind", label), `${label} kind`) !== expectedKind) {
    throw new Error("SYTUI_FIXTURE_KIND_UNSUPPORTED");
  }
  return root;
}

function decimalId(value: JsonValue, label: string): string {
  const id = stringValue(value, label);
  if (!UINT64.test(id)) throw new Error(`SYTUI_UINT64_INVALID:${label}`);
  return id;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
