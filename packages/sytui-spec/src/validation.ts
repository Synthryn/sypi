import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  type ContractErrorCode,
  type ContractResult,
} from "./errors.ts";
import { verifyManifest } from "./manifest.ts";
import {
  normalizeJsonValue,
  serializeCanonicalJson,
  type JsonObject,
  type JsonValue,
} from "./json.ts";
import {
  getContractSchemaDocument,
  getContractSchemaNode,
  type ContractSchemaId,
  type JsonSchemaDocument,
  type JsonSchemaNode,
} from "./schema-documents.ts";

interface ValidationIssue {
  readonly code: ContractErrorCode;
  readonly path: string;
  readonly expected: string;
  readonly remedy: string;
}

const UINT64_MAX = 18_446_744_073_709_551_615n;
const MAX_SCHEMA_DEPTH = 512;
const MAX_GRAPH_DEPTH = 4096;

export function validateContractValue(
  schemaId: ContractSchemaId,
  value: unknown,
): ContractResult<JsonValue> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const documentValue = getContractSchemaDocument(schemaId);
  const schemaIssue = validateSchemaNode(
    getContractSchemaNode(schemaId),
    normalized.value,
    documentValue,
    "$",
    0,
  );
  if (schemaIssue !== null) return issueFailure(schemaId, normalized.value, schemaIssue);
  if (schemaId === "ContractManifest") {
    const verified = verifyManifest(normalized.value);
    if (!verified.ok) return Object.freeze({ ok: false, error: verified.error });
  }
  const crossIssue = validateCrossReferences(schemaId, normalized.value);
  if (crossIssue !== null) return issueFailure(schemaId, normalized.value, crossIssue);
  return contractSuccess(normalized.value);
}

function validateSchemaNode(
  schema: JsonSchemaNode,
  value: JsonValue,
  documentValue: JsonSchemaDocument,
  path: string,
  depth: number,
): ValidationIssue | null {
  if (depth > MAX_SCHEMA_DEPTH) {
    return issue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      "bounded schema depth",
      "reduce nested contract depth",
    );
  }
  if (schema.$ref !== undefined) {
    const prefix = "#/$defs/";
    if (!schema.$ref.startsWith(prefix)) {
      return issue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "a local closed-schema reference",
        "use a declared local schema definition",
      );
    }
    const name = schema.$ref.slice(prefix.length);
    const referenced = Object.hasOwn(documentValue.$defs, name)
      ? documentValue.$defs[name]
      : undefined;
    if (referenced === undefined) {
      return issue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "an existing schema definition",
        "restore the versioned schema artifact",
      );
    }
    const referencedIssue = validateSchemaNode(referenced, value, documentValue, path, depth + 1);
    if (referencedIssue !== null) return referencedIssue;
    if (name === "Uint64" && typeof value === "string" && BigInt(value) > UINT64_MAX) {
      return issue(
        "SYTUI_ID_OUT_OF_RANGE",
        path,
        "an unsigned 64-bit decimal string",
        "use a value from 0 through 18446744073709551615",
      );
    }
    return null;
  }
  if (schema.oneOf !== undefined) {
    let matches = 0;
    for (const candidate of schema.oneOf) {
      if (validateSchemaNode(candidate, value, documentValue, path, depth + 1) === null)
        matches += 1;
    }
    if (matches !== 1) {
      return issue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "exactly one closed schema variant",
        "select one declared discriminator and remove fields from other variants",
      );
    }
  }
  if (schema.const !== undefined && value !== schema.const) {
    return issue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      `the required literal ${String(schema.const)}`,
      "use the exact contract discriminator",
    );
  }
  if (schema.enum !== undefined && !schema.enum.some((candidate) => candidate === value)) {
    return issue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      "a declared closed-enum value",
      "use one of the values declared by the exact schema revision",
    );
  }
  if (schema.type !== undefined && !matchesType(schema.type, value)) {
    return issue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      `JSON type ${schema.type}`,
      "send the field using its declared JSON representation",
    );
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && codePointLength(value) < schema.minLength) {
      return lengthIssue(path, "string", schema.minLength, "minimum");
    }
    if (schema.maxLength !== undefined && codePointLength(value) > schema.maxLength) {
      return lengthIssue(path, "string", schema.maxLength, "maximum");
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) {
      return issue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "a string matching the declared bounded grammar",
        "use the canonical string grammar from the schema",
      );
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum)
      return rangeIssue(path, schema.minimum, "minimum");
    if (schema.maximum !== undefined && value > schema.maximum)
      return rangeIssue(path, schema.maximum, "maximum");
  }
  if (isJsonArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return lengthIssue(path, "array", schema.minItems, "minimum");
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      return lengthIssue(path, "array", schema.maxItems, "maximum");
    }
    if (schema.uniqueItems === true) {
      const seen = new Set<string>();
      for (const candidate of value) {
        const identity = serializeCanonicalJson(candidate);
        if (seen.has(identity)) {
          return issue(
            "SYTUI_SCHEMA_VALIDATION_FAILED",
            path,
            "unique array entries",
            "remove the duplicate array entry",
          );
        }
        seen.add(identity);
      }
    }
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index += 1) {
        const candidate = value[index];
        if (candidate === undefined) continue;
        const candidateIssue = validateSchemaNode(
          schema.items,
          candidate,
          documentValue,
          `${path}[${index}]`,
          depth + 1,
        );
        if (candidateIssue !== null) return candidateIssue;
      }
    }
  }
  const objectValue = asJsonObject(value);
  if (objectValue !== null && schema.properties !== undefined) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(objectValue, key)) {
        return issue(
          "SYTUI_SCHEMA_VALIDATION_FAILED",
          appendValidationPath(path, key),
          "a required closed-schema field",
          "provide every required field for this exact schema revision",
        );
      }
    }
    for (const key of Object.keys(objectValue)) {
      const propertySchema = Object.hasOwn(schema.properties, key)
        ? schema.properties[key]
        : undefined;
      if (propertySchema === undefined) {
        if (schema.additionalProperties === false) {
          return issue(
            "SYTUI_SCHEMA_VALIDATION_FAILED",
            appendUnknownValidationPath(path, key),
            "only declared closed-schema fields",
            "remove the unknown field or negotiate a schema revision that declares it",
          );
        }
        continue;
      }
      const propertyValue = objectValue[key];
      if (propertyValue === undefined) continue;
      const propertyIssue = validateSchemaNode(
        propertySchema,
        propertyValue,
        documentValue,
        appendValidationPath(path, key),
        depth + 1,
      );
      if (propertyIssue !== null) return propertyIssue;
    }
  }
  return null;
}

function validateCrossReferences(
  schemaId: ContractSchemaId,
  value: JsonValue,
): ValidationIssue | null {
  switch (schemaId) {
    case "SceneSnapshot":
      return validateScene(value);
    case "SemanticSnapshot":
      return validateSemanticSnapshot(value);
    case "CellFrame":
      return validateCellFrame(value);
    case "TerminalTransaction":
      return validateTerminalTransaction(value);
    case "CapabilitySnapshot":
      return validateCapabilitySnapshot(value, null);
    case "ModeLease":
      return validateModeLease(value);
    case "AccessibilitySnapshot":
      return validateAccessibilitySnapshot(value);
    case "Scenario":
      return validateScenario(value);
    case "TraceRecord":
      return validateTraceRecord(value);
    case "BenchmarkResult":
      return validateBenchmarkResult(value);
    case "ExtensionManifest":
      return validateExtensionManifest(value);
    case "ContractManifest":
      return null;
    case "TraceGap":
      return validateTraceGap(value);
    case "BenchmarkEnvironment":
    case "BridgeAction":
    case "CapabilityRequest":
    case "CompatibilityAxes":
    case "ContractRevisionRecord":
    case "FailureRecord":
    case "FeatureRevision":
    case "ResourceProfile":
    case "RouteEvidence":
    case "TaskOutcome":
      return null;
  }
}

function validateScene(value: JsonValue): ValidationIssue | null {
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

function validateSemanticSnapshot(value: JsonValue): ValidationIssue | null {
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

function validateCellFrame(value: JsonValue): ValidationIssue | null {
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

function validateTerminalTransaction(value: JsonValue): ValidationIssue | null {
  const transaction = asJsonObject(value);
  if (transaction === null) return internalShapeIssue("$");
  const encoded = stringField(transaction, "encodedBase64");
  const boundaries = asJsonArray(transaction.writeBoundaries);
  const operations = asJsonArray(transaction.operations);
  const accepted = numberField(transaction, "acceptedByteOffset");
  const profile = asJsonObject(transaction.resourceProfile);
  const messageBytes = numberField(profile, "messageBytes");
  const outputBytes = numberField(profile, "outputBytes");
  const operationLimit = numberField(profile, "terminalOperations");
  const boundaryLimit = numberField(profile, "writeBoundaries");
  if (
    encoded === null ||
    boundaries === null ||
    operations === null ||
    accepted === null ||
    profile === null ||
    messageBytes === null ||
    outputBytes === null ||
    operationLimit === null ||
    boundaryLimit === null
  ) {
    return internalShapeIssue("$");
  }
  const byteLength = base64ByteLength(encoded);
  if (byteLength === null || accepted > byteLength) {
    return crossReferenceIssue("$.acceptedByteOffset", "an accepted offset within encoded bytes");
  }
  if (byteLength > outputBytes) {
    return resourceIssue(
      "$.encodedBase64",
      `encoded output no larger than the resource profile outputBytes limit ${outputBytes}`,
    );
  }
  if (operations.length > operationLimit) {
    return resourceIssue(
      "$.operations",
      `an operation count no larger than the terminalOperations limit ${operationLimit}`,
    );
  }
  if (boundaries.length > boundaryLimit) {
    return resourceIssue(
      "$.writeBoundaries",
      `a write-boundary count no larger than the writeBoundaries limit ${boundaryLimit}`,
    );
  }
  const canonicalMessageBytes = Buffer.byteLength(serializeCanonicalJson(value), "utf8");
  if (canonicalMessageBytes > messageBytes) {
    return resourceIssue(
      "$",
      `a canonical transaction no larger than the resource profile messageBytes limit ${messageBytes}`,
    );
  }
  let previousBoundary = 0;
  for (let index = 0; index < boundaries.length; index += 1) {
    const boundary = boundaries[index];
    if (typeof boundary !== "number" || boundary <= previousBoundary || boundary > byteLength) {
      return crossReferenceIssue(
        `$.writeBoundaries[${index}]`,
        "strictly increasing byte boundaries",
      );
    }
    previousBoundary = boundary;
  }
  if (
    (byteLength === 0 && boundaries.length !== 0) ||
    (byteLength > 0 && previousBoundary !== byteLength)
  ) {
    return crossReferenceIssue("$.writeBoundaries", "a final boundary at the encoded byte length");
  }
  const route = asJsonObject(transaction.routeEvidence);
  const routeGeneration = stringField(route, "routeGeneration");
  const capabilityIssue = validateCapabilitySnapshot(
    transaction.capabilitySnapshot,
    routeGeneration,
  );
  if (capabilityIssue !== null) return capabilityIssue;
  const leases = asJsonArray(transaction.modeLeases);
  if (leases === null) return internalShapeIssue("$.modeLeases");
  const modes = new Set<string>();
  for (let index = 0; index < leases.length; index += 1) {
    const lease = asJsonObject(leases[index]);
    const mode = stringField(lease, "mode");
    if (mode === null || modes.has(mode)) {
      return crossReferenceIssue(
        `$.modeLeases[${index}].mode`,
        "one lease record per terminal mode",
      );
    }
    modes.add(mode);
    const leaseIssue = validateModeLease(leases[index] ?? null);
    if (leaseIssue !== null) return leaseIssue;
  }
  const stateIssue = validateTransactionState(transaction, accepted, byteLength);
  if (stateIssue !== null) return stateIssue;
  return null;
}

function validateTransactionState(
  transaction: JsonObject,
  accepted: number,
  byteLength: number,
): ValidationIssue | null {
  const writerState = stringField(transaction, "writerState");
  const outcome = stringField(transaction, "outcome");
  const recoveryState = stringField(transaction, "recoveryState");
  if (writerState === null || outcome === null || recoveryState === null) {
    return internalShapeIssue("$.writerState");
  }
  const expected = transactionStateExpectation(writerState);
  if (
    expected === null ||
    outcome !== expected.outcome ||
    (recoveryState !== expected.recovery &&
      !(expected.allowsRestored === true && recoveryState === "restored"))
  ) {
    return crossReferenceIssue(
      "$.writerState",
      "writer, outcome, and recovery states from one declared transaction phase",
    );
  }
  if (writerState === "writerAccepted" && accepted !== byteLength) {
    return crossReferenceIssue(
      "$.acceptedByteOffset",
      "full-byte acceptance only for a completed writer",
    );
  }
  if (writerState === "idle" && accepted !== 0) {
    return crossReferenceIssue(
      "$.acceptedByteOffset",
      "zero accepted bytes while the writer is idle",
    );
  }
  if (writerState !== "writerAccepted" && byteLength > 0 && accepted >= byteLength) {
    return crossReferenceIssue(
      "$.acceptedByteOffset",
      "a partial accepted-byte offset until writer acceptance completes",
    );
  }
  return null;
}

function transactionStateExpectation(
  writerState: string,
): Readonly<{ outcome: string; recovery: string; allowsRestored?: true }> | null {
  switch (writerState) {
    case "desynchronized":
      return { outcome: "desynchronized", recovery: "full-frame-required" };
    case "failed":
      return { outcome: "failed", recovery: "none" };
    case "idle":
    case "writing":
      return { outcome: "pending", recovery: "none" };
    case "recovering":
      return { outcome: "pending", recovery: "reconciling" };
    case "writerAccepted":
      return { outcome: "completed", recovery: "none", allowsRestored: true };
    default:
      return null;
  }
}

function validateCapabilitySnapshot(
  value: JsonValue | undefined,
  expectedGeneration: string | null,
): ValidationIssue | null {
  const snapshot = asJsonObject(value);
  const generation = stringField(snapshot, "routeGeneration");
  const evidence = asJsonArray(snapshot?.evidence);
  if (snapshot === null || generation === null || evidence === null)
    return internalShapeIssue("$.capabilitySnapshot");
  if (expectedGeneration !== null && generation !== expectedGeneration) {
    return crossReferenceIssue(
      "$.capabilitySnapshot.routeGeneration",
      "the current route generation",
    );
  }
  const features = new Set<string>();
  for (let index = 0; index < evidence.length; index += 1) {
    const record = asJsonObject(evidence[index]);
    const feature = stringField(record, "feature");
    const recordGeneration = stringField(record, "routeGeneration");
    if (feature === null || recordGeneration !== generation || features.has(feature)) {
      return crossReferenceIssue(
        `$.capabilitySnapshot.evidence[${index}]`,
        "unique feature evidence from the current route generation",
      );
    }
    features.add(feature);
  }
  return null;
}

function validateModeLease(value: JsonValue): ValidationIssue | null {
  const lease = asJsonObject(value);
  const count = numberField(lease, "count");
  if (lease === null || count === null) return internalShapeIssue("$.modeLease");
  if ((lease.state === "released" && count !== 0) || (lease.state === "acquired" && count === 0)) {
    return crossReferenceIssue("$.modeLease.count", "a lease count consistent with its state");
  }
  return null;
}

function validateAccessibilitySnapshot(value: JsonValue): ValidationIssue | null {
  const snapshot = asJsonObject(value);
  const nodes = asJsonArray(snapshot?.nodes);
  const projection = asJsonArray(snapshot?.textualProjection);
  const updates = asJsonArray(snapshot?.liveUpdates);
  if (snapshot === null || nodes === null || projection === null || updates === null)
    return internalShapeIssue("$");
  const nodeIds = collectUniqueIds(nodes, "$.nodes");
  if (nodeIds.issue !== null) return nodeIds.issue;
  const childrenByNode = new Map<string, readonly JsonValue[]>();
  for (const nodeValue of nodes) {
    const node = asJsonObject(nodeValue);
    const id = stringField(node, "id");
    if (id === null) return internalShapeIssue("$.nodes");
    childrenByNode.set(id, []);
  }
  for (let index = 0; index < nodes.length; index += 1) {
    const node = asJsonObject(nodes[index]);
    const id = stringField(node, "id");
    const parentId = node?.parentId;
    const relationships = asJsonArray(node?.relationships);
    if (node === null || id === null || relationships === null) {
      return internalShapeIssue(`$.nodes[${index}]`);
    }
    if (parentId !== null) {
      if (typeof parentId !== "string" || !nodeIds.ids.has(parentId)) {
        return crossReferenceIssue(
          `$.nodes[${index}].parentId`,
          "an existing accessibility parent",
        );
      }
      const children = childrenByNode.get(parentId);
      if (children === undefined) return internalShapeIssue(`$.nodes[${index}]`);
      childrenByNode.set(parentId, [...children, id]);
    }
    for (const relationship of relationships) {
      if (typeof relationship !== "string" || !nodeIds.ids.has(relationship)) {
        return crossReferenceIssue(
          `$.nodes[${index}].relationships`,
          "existing accessibility nodes",
        );
      }
    }
    if (node.redacted === true && node.value !== null) {
      return crossReferenceIssue(`$.nodes[${index}].value`, "null for a redacted sensitive value");
    }
    const textRange = asJsonObject(node.textRange);
    if (textRange !== null) {
      const start = numberField(textRange, "start");
      const end = numberField(textRange, "end");
      if (start === null || end === null || start > end) {
        return crossReferenceIssue(`$.nodes[${index}].textRange`, "an ordered text range");
      }
    }
  }
  const cycleIssue = detectGraphCycle(childrenByNode, "$.nodes");
  if (cycleIssue !== null) return cycleIssue;
  if (
    snapshot.focusedNodeId !== null &&
    (typeof snapshot.focusedNodeId !== "string" || !nodeIds.ids.has(snapshot.focusedNodeId))
  ) {
    return crossReferenceIssue("$.focusedNodeId", "an existing accessibility node");
  }
  const orders = new Set<number>();
  for (let index = 0; index < projection.length; index += 1) {
    const record = asJsonObject(projection[index]);
    const nodeId = stringField(record, "nodeId");
    const order = numberField(record, "order");
    if (nodeId === null || order === null || !nodeIds.ids.has(nodeId) || orders.has(order)) {
      return crossReferenceIssue(
        `$.textualProjection[${index}]`,
        "unique ordered records for existing nodes",
      );
    }
    orders.add(order);
  }
  for (let index = 0; index < updates.length; index += 1) {
    const nodeId = stringField(asJsonObject(updates[index]), "nodeId");
    if (nodeId === null || !nodeIds.ids.has(nodeId)) {
      return crossReferenceIssue(
        `$.liveUpdates[${index}].nodeId`,
        "an existing accessibility node",
      );
    }
  }
  return null;
}

function validateScenario(value: JsonValue): ValidationIssue | null {
  const scenario = asJsonObject(value);
  const route = asJsonObject(scenario?.routeEvidence);
  const routeGeneration = stringField(route, "routeGeneration");
  const events = asJsonArray(scenario?.events);
  if (scenario === null || routeGeneration === null || events === null)
    return internalShapeIssue("$");
  const capabilityIssue = validateCapabilitySnapshot(scenario.capabilitySnapshot, routeGeneration);
  if (capabilityIssue !== null) return capabilityIssue;
  let previousSequence = -1n;
  let previousTime = -1n;
  for (let index = 0; index < events.length; index += 1) {
    const event = asJsonObject(events[index]);
    const sequence = uint64Field(event, "sequence");
    const time = uint64Field(event, "virtualTimeMicros");
    if (sequence === null || time === null) return internalShapeIssue(`$.events[${index}]`);
    if (sequence <= previousSequence || time < previousTime)
      return orderedIssue(`$.events[${index}]`);
    previousSequence = sequence;
    previousTime = time;
    if (event?.kind === "resize" && event.routeGeneration !== routeGeneration) {
      return crossReferenceIssue(
        `$.events[${index}].routeGeneration`,
        "the current scenario route generation",
      );
    }
  }
  return null;
}

function validateTraceRecord(value: JsonValue): ValidationIssue | null {
  const trace = asJsonObject(value);
  const attempted = numberField(trace, "bytesAttempted");
  const accepted = numberField(trace, "bytesAccepted");
  if (trace === null || attempted === null || accepted === null) return internalShapeIssue("$");
  return accepted <= attempted
    ? null
    : crossReferenceIssue(
        "$.bytesAccepted",
        "an accepted byte count no greater than attempted bytes",
      );
}

function validateBenchmarkResult(value: JsonValue): ValidationIssue | null {
  const result = asJsonObject(value);
  const p50 = numberField(result, "p50Micros");
  const p95 = numberField(result, "p95Micros");
  const p99 = numberField(result, "p99Micros");
  const max = numberField(result, "maxMicros");
  const samples = numberField(result, "samples");
  if (
    result === null ||
    p50 === null ||
    p95 === null ||
    p99 === null ||
    max === null ||
    samples === null
  ) {
    return internalShapeIssue("$");
  }
  if (p50 > p95 || p95 > p99 || p99 > max) {
    return crossReferenceIssue("$", "monotonic p50, p95, p99, and maximum measurements");
  }
  if (result.status === "unavailable" && samples !== 0) {
    return crossReferenceIssue("$.samples", "zero samples for an unavailable benchmark");
  }
  return null;
}

function validateExtensionManifest(value: JsonValue): ValidationIssue | null {
  const manifest = asJsonObject(value);
  const requests = asJsonArray(manifest?.capabilityRequests);
  if (manifest === null || requests === null) return internalShapeIssue("$");
  const identities = new Set<string>();
  for (let index = 0; index < requests.length; index += 1) {
    const request = asJsonObject(requests[index]);
    const capability = stringField(request, "capability");
    const scope = stringField(request, "scope");
    if (capability === null || scope === null)
      return internalShapeIssue(`$.capabilityRequests[${index}]`);
    const identity = `${capability}\u0000${scope}`;
    if (identities.has(identity)) {
      return crossReferenceIssue(
        `$.capabilityRequests[${index}]`,
        "unique capability and scope requests",
      );
    }
    identities.add(identity);
  }
  return null;
}

function validateTraceGap(value: JsonValue): ValidationIssue | null {
  const gap = asJsonObject(value);
  const from = uint64Field(gap, "fromSequence");
  const to = uint64Field(gap, "toSequence");
  const dropped = numberField(gap, "droppedRecords");
  if (gap === null || from === null || to === null || dropped === null)
    return internalShapeIssue("$");
  if (to < from || BigInt(dropped) !== to - from + 1n) {
    return crossReferenceIssue("$", "an inclusive ordered gap matching the dropped record count");
  }
  return null;
}

function detectGraphCycle(
  childrenByNode: ReadonlyMap<string, readonly JsonValue[]>,
  path: string,
): ValidationIssue | null {
  const state = new Map<string, "active" | "complete">();
  const visit = (id: string, depth: number): ValidationIssue | null => {
    if (depth > MAX_GRAPH_DEPTH) {
      return issue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        `an ownership graph depth no greater than ${MAX_GRAPH_DEPTH}`,
        "reduce the candidate graph depth before retrying",
      );
    }
    const existing = state.get(id);
    if (existing === "active") {
      return issue(
        "SYTUI_GRAPH_CYCLE",
        path,
        "an acyclic ownership graph",
        "remove the ownership cycle and retain explicit non-owning relationships",
      );
    }
    if (existing === "complete") return null;
    state.set(id, "active");
    for (const child of childrenByNode.get(id) ?? []) {
      if (typeof child !== "string") continue;
      const childIssue = visit(child, depth + 1);
      if (childIssue !== null) return childIssue;
    }
    state.set(id, "complete");
    return null;
  };
  for (const id of childrenByNode.keys()) {
    const graphIssue = visit(id, 0);
    if (graphIssue !== null) return graphIssue;
  }
  return null;
}

function collectUniqueIds(
  values: readonly JsonValue[],
  path: string,
): Readonly<{ readonly ids: ReadonlySet<string>; readonly issue: ValidationIssue | null }> {
  const ids = new Set<string>();
  for (let index = 0; index < values.length; index += 1) {
    const id = stringField(asJsonObject(values[index]), "id");
    if (id === null) return { ids, issue: internalShapeIssue(`${path}[${index}].id`) };
    if (ids.has(id)) {
      return {
        ids,
        issue: crossReferenceIssue(`${path}[${index}].id`, "a unique abstract 64-bit ID"),
      };
    }
    ids.add(id);
  }
  return { ids, issue: null };
}

function primitiveKindsAgree(kind: string, propsKind: string): boolean {
  const expected = new Map<string, string>([
    ["CustomSurface", "custom-surface"],
    ["Input", "input"],
    ["Overlay", "overlay"],
    ["Portal", "portal"],
    ["ScrollArea", "scroll-area"],
    ["Text", "text"],
    ["View", "view"],
  ]);
  return expected.get(kind) === propsKind;
}

function base64ByteLength(value: string): number | null {
  if (value.length === 0) return 0;
  if (value.length % 4 !== 0) return null;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function matchesType(type: NonNullable<JsonSchemaNode["type"]>, value: JsonValue): boolean {
  switch (type) {
    case "array":
      return Array.isArray(value);
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value);
    case "null":
      return value === null;
    case "number":
      return typeof value === "number";
    case "object":
      return asJsonObject(value) !== null;
    case "string":
      return typeof value === "string";
  }
}

function asJsonObject(value: JsonValue | undefined): JsonObject | null {
  return typeof value === "object" && value !== null && !isJsonArray(value) ? value : null;
}

function asJsonArray(value: JsonValue | undefined): readonly JsonValue[] | null {
  return Array.isArray(value) ? value : null;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function stringField(value: JsonObject | null, key: string): string | null {
  const field = value?.[key];
  return typeof field === "string" ? field : null;
}

function numberField(value: JsonObject | null, key: string): number | null {
  const field = value?.[key];
  return typeof field === "number" ? field : null;
}

function uint64Field(value: JsonObject | null, key: string): bigint | null {
  const field = stringField(value, key);
  return field === null ? null : BigInt(field);
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function issue(
  code: ContractErrorCode,
  path: string,
  expected: string,
  remedy: string,
): ValidationIssue {
  return { code, path, expected, remedy };
}

function crossReferenceIssue(path: string, expected: string): ValidationIssue {
  return issue(
    "SYTUI_CROSS_REFERENCE_INVALID",
    path,
    expected,
    "correct the reference against the same complete candidate before retrying",
  );
}

function resourceIssue(path: string, expected: string): ValidationIssue {
  return issue(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    path,
    expected,
    "reduce the candidate to the negotiated numeric resource profile before retrying",
  );
}

function orderedIssue(path: string): ValidationIssue {
  return crossReferenceIssue(
    path,
    "strictly ordered sequence values and nondecreasing virtual time",
  );
}

function internalShapeIssue(path: string): ValidationIssue {
  return issue(
    "SYTUI_SCHEMA_VALIDATION_FAILED",
    path,
    "the validated closed-schema shape",
    "restore the exact schema artifact and retry validation",
  );
}

function lengthIssue(
  path: string,
  kind: "array" | "string",
  limit: number,
  direction: "maximum" | "minimum",
): ValidationIssue {
  return issue(
    "SYTUI_SCHEMA_VALIDATION_FAILED",
    path,
    `${direction} ${kind} length ${limit}`,
    `adjust the ${kind} length to the declared resource bound`,
  );
}

function rangeIssue(
  path: string,
  limit: number,
  direction: "maximum" | "minimum",
): ValidationIssue {
  return issue(
    "SYTUI_SCHEMA_VALIDATION_FAILED",
    path,
    `${direction} numeric value ${limit}`,
    "use a value within the declared safe numeric range",
  );
}

function issueFailure(
  schemaId: ContractSchemaId,
  candidate: JsonValue,
  value: ValidationIssue,
): ContractResult<never> {
  return contractFailure({
    code: value.code,
    class: value.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
    operation: "schema.validate",
    expected: [`${schemaId}: ${value.expected}`],
    received: [`<invalid-at:${value.path}>`],
    remedy: value.remedy,
    context: validationContext(schemaId, candidate),
  });
}

function validationContext(schemaId: ContractSchemaId, candidate: JsonValue) {
  const value = asJsonObject(candidate);
  const generation = stringField(value, "sessionGeneration") ?? stringField(value, "generation");
  return contractErrorContext({
    contractId: schemaContractId(schemaId),
    contractRevision: "0.2",
    generation,
    correlationId: stringField(value, "correlationId"),
    traceId: schemaId === "TraceRecord" ? stringField(value, "runId") : null,
    instanceId: stringField(value, "instanceId"),
  });
}

function schemaContractId(schemaId: ContractSchemaId): string {
  switch (schemaId) {
    case "AccessibilitySnapshot":
    case "BridgeAction":
      return "accessibility";
    case "CellFrame":
      return "CellFrame";
    case "SemanticSnapshot":
      return "events";
    case "Scenario":
      return "scenarios";
    case "CapabilitySnapshot":
    case "ModeLease":
    case "RouteEvidence":
    case "TerminalTransaction":
      return "TerminalTransaction";
    case "BenchmarkEnvironment":
    case "BenchmarkResult":
    case "TraceGap":
    case "TraceRecord":
      return "traces";
    case "CapabilityRequest":
    case "CompatibilityAxes":
    case "ContractManifest":
    case "ContractRevisionRecord":
    case "ExtensionManifest":
    case "FailureRecord":
    case "FeatureRevision":
    case "ResourceProfile":
    case "SceneSnapshot":
    case "TaskOutcome":
      return "sytui.core";
  }
}

function appendValidationPath(path: string, key: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(key)) return `${path}.${key}`;
  return `${path}[<key:length=${key.length}>]`;
}

function appendUnknownValidationPath(path: string, key: string): string {
  return `${path}[<unknown-key:length=${key.length}>]`;
}
