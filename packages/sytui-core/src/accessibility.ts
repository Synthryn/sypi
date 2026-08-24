import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  sha256Text,
  validateContractValue,
  type AccessibilityNode,
  type AccessibilitySnapshot,
  type ContractResult,
  type SemanticState,
} from "@sytui/spec";

const UINT64_MAX = 18_446_744_073_709_551_615n;
const MAX_NODES = 4096;
const MAX_TEXT = 65_536;
const MAX_LINES = 4096;
const MAX_DIMENSION = 32_768;

export type AccessibilityAction = AccessibilityNode["actions"][number];
export type AccessibilityRole = AccessibilityNode["role"];

export interface AccessibilitySourceBounds {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface AccessibilitySourceTextRange {
  readonly start: number;
  readonly end: number;
}

/** Framework-neutral semantic input for the sibling accessibility projection. */
export interface AccessibilitySourceNode {
  readonly id: bigint;
  readonly parentId: bigint | null;
  readonly role: AccessibilityRole;
  readonly name: string;
  readonly description?: string | null;
  readonly value?: string | null;
  readonly text?: string;
  readonly state: SemanticState;
  readonly relationships?: readonly bigint[];
  readonly actions?: readonly AccessibilityAction[];
  readonly textRange?: AccessibilitySourceTextRange | null;
  readonly bounds?: AccessibilitySourceBounds | null;
  readonly sensitive?: boolean;
  readonly live?: "assertive" | "off" | "polite";
}

export interface AccessibilityProjectionInput {
  readonly sessionGeneration: bigint;
  readonly revision: bigint;
  readonly focusedNodeId: bigint | null;
  readonly nodes: readonly AccessibilitySourceNode[];
  /**
   * The last admitted projection, when this render is an incremental update.
   * It is deliberately an input rather than retained mutable state so callers
   * can keep projection ownership with their render/session lifecycle.
   */
  readonly previousSnapshot?: AccessibilitySnapshot | null;
  /** A recovery boundary always requires a complete semantic projection. */
  readonly recovery?: boolean;
  readonly fullResync?: boolean;
}

export interface AccessibilityOpenViewOptions {
  readonly includeDescriptions?: boolean;
  readonly maxLines?: number;
}

export interface AccessibilityTextLine {
  readonly nodeId: string;
  readonly order: number;
  readonly text: string;
}

export interface AccessibilityView {
  readonly kind: "accessibility-view";
  readonly revision: string;
  readonly focusedNodeId: string | null;
  readonly lines: readonly string[];
  readonly records: readonly AccessibilityTextLine[];
  readonly semanticHash: string;
}

export function createAccessibilitySnapshot(
  input: AccessibilityProjectionInput,
): ContractResult<AccessibilitySnapshot> {
  try {
    validateProjectionInput(input);
    const previousSnapshot = input.previousSnapshot ?? null;
    if (previousSnapshot !== null) {
      const previousValidation = validateContractValue("AccessibilitySnapshot", previousSnapshot);
      if (!previousValidation.ok) return previousValidation;
    }
    const sessionGeneration = uint64(input.sessionGeneration, "session generation");
    const revision = uint64(input.revision, "revision");
    const generationChanged =
      previousSnapshot !== null && previousSnapshot.sessionGeneration !== sessionGeneration;
    const fullResync = requiresFullResync(input, previousSnapshot, generationChanged);
    const ids = new Set<string>();
    const nodes: AccessibilityNode[] = [];
    const textualProjection: AccessibilityTextLine[] = [];
    const candidateLiveUpdates: AccessibilitySnapshot["liveUpdates"][number][] = [];

    for (const source of input.nodes) {
      const id = uint64(source.id, "node ID");
      if (ids.has(id)) invalid("unique accessibility node IDs", id);
      ids.add(id);
    }

    for (const source of input.nodes) {
      const id = uint64(source.id, "node ID");
      const parentId = source.parentId === null ? null : uint64(source.parentId, "parent node ID");
      if (parentId !== null && !ids.has(parentId)) {
        reference("parent IDs that name a projected node", parentId);
      }
      const sensitive = source.sensitive === true;
      const name = accessibilityName(source.name);
      const description = source.description ?? null;
      const value = sensitive ? null : (source.value ?? null);
      const text = accessibilityText(name, value, description, source.text, sensitive);
      const actions = uniqueActions(source.actions ?? []);
      const node = Object.freeze({
        id,
        parentId,
        role: source.role,
        name,
        description:
          description === null ? null : boundedText(description, "accessibility description"),
        value: value === null ? null : boundedText(value, "accessibility value"),
        state: freezeState(source.state),
        relationships: normalizeRelationships(source.relationships ?? [], ids),
        actions: Object.freeze(actions),
        textRange:
          source.textRange === undefined || source.textRange === null
            ? null
            : normalizeTextRange(source.textRange),
        bounds:
          source.bounds === undefined || source.bounds === null
            ? null
            : normalizeBounds(source.bounds),
        redacted: sensitive,
      });
      nodes.push(node);
      textualProjection.push(Object.freeze({ nodeId: id, order: textualProjection.length, text }));
      if (source.live !== undefined && source.live !== "off" && text !== "") {
        candidateLiveUpdates.push(Object.freeze({ nodeId: id, politeness: source.live, text }));
      }
    }

    const liveUpdates = fullResync
      ? candidateLiveUpdates
      : filterChangedLiveUpdates(previousSnapshot, candidateLiveUpdates, textualProjection);

    const focusedNodeId = normalizeFocusedNodeId(input.focusedNodeId, ids);
    const snapshot: AccessibilitySnapshot = Object.freeze({
      spec: Object.freeze({ contractId: "accessibility" as const, revision: "0.4" as const }),
      sessionGeneration,
      revision,
      focusedNodeId,
      nodes: Object.freeze(nodes),
      textualProjection: Object.freeze(textualProjection),
      liveUpdates: Object.freeze(liveUpdates),
      fullResync,
    });
    const validated = validateContractValue("AccessibilitySnapshot", snapshot);
    if (!validated.ok) return validated;
    return contractSuccess(snapshot);
  } catch (cause: unknown) {
    return accessibilityFailure(cause);
  }
}

function requiresFullResync(
  input: AccessibilityProjectionInput,
  previousSnapshot: AccessibilitySnapshot | null,
  generationChanged: boolean,
): boolean {
  return (
    previousSnapshot === null ||
    input.fullResync === true ||
    input.recovery === true ||
    generationChanged
  );
}

function filterChangedLiveUpdates(
  previousSnapshot: AccessibilitySnapshot | null,
  updates: readonly AccessibilitySnapshot["liveUpdates"][number][],
  currentProjection: readonly AccessibilityTextLine[],
): readonly AccessibilitySnapshot["liveUpdates"][number][] {
  if (previousSnapshot === null) return updates;

  const previousTextByNodeId = new Map<string, string>(
    previousSnapshot.textualProjection.map((record) => [record.nodeId, record.text]),
  );
  const previousUpdateByNodeId = new Map<string, AccessibilitySnapshot["liveUpdates"][number]>(
    previousSnapshot.liveUpdates.map((update) => [update.nodeId, update]),
  );
  const currentTextByNodeId = new Map<string, string>(
    currentProjection.map((record) => [record.nodeId, record.text]),
  );

  return updates.filter((update) =>
    hasChangedLiveUpdate(update, previousTextByNodeId, previousUpdateByNodeId, currentTextByNodeId),
  );
}

function hasChangedLiveUpdate(
  update: AccessibilitySnapshot["liveUpdates"][number],
  previousTextByNodeId: ReadonlyMap<string, string>,
  previousUpdateByNodeId: ReadonlyMap<string, AccessibilitySnapshot["liveUpdates"][number]>,
  currentTextByNodeId: ReadonlyMap<string, string>,
): boolean {
  const previousText = previousTextByNodeId.get(update.nodeId);
  if (previousText !== update.text) return true;
  const previousUpdate = previousUpdateByNodeId.get(update.nodeId);
  if (previousUpdate !== undefined) {
    return previousUpdate.politeness !== update.politeness;
  }
  // A previous incremental frame may intentionally omit a live update. Its
  // complete textual projection still proves that the announcement is not new.
  return currentTextByNodeId.get(update.nodeId) !== previousText;
}

export function openAccessibilityView(
  snapshot: AccessibilitySnapshot,
  options: AccessibilityOpenViewOptions = {},
): ContractResult<AccessibilityView> {
  try {
    const validated = validateContractValue("AccessibilitySnapshot", snapshot);
    if (!validated.ok) return validated;
    const maxLines = options.maxLines ?? MAX_LINES;
    if (!Number.isSafeInteger(maxLines) || maxLines < 1 || maxLines > MAX_LINES) {
      invalid("a maximum accessibility view line count between 1 and 4096", String(maxLines));
    }
    const includeDescriptions = options.includeDescriptions ?? true;
    const nodesById = new Map<string, AccessibilityNode>(
      snapshot.nodes.map((node) => [node.id, node]),
    );
    const records = snapshot.textualProjection.slice(0, maxLines).map((record) => {
      const node = nodesById.get(record.nodeId);
      const description =
        includeDescriptions && node?.description !== null ? node?.description : null;
      const text =
        description === null || description === undefined
          ? record.text
          : `${record.text} — ${description}`;
      return Object.freeze({ nodeId: record.nodeId, order: record.order, text });
    });
    const focusedNodeId = snapshot.focusedNodeId;
    const lines = records
      .flatMap((record) =>
        splitAccessibilityLines(record.text).map((text, lineIndex) => ({
          focused: record.nodeId === focusedNodeId && lineIndex === 0,
          text,
        })),
      )
      .slice(0, maxLines)
      .map(({ focused, text }) => `${focused ? "> " : "  "}${text}`);
    const view = Object.freeze({
      kind: "accessibility-view" as const,
      revision: snapshot.revision,
      focusedNodeId,
      lines: Object.freeze(lines),
      records: Object.freeze(records),
      semanticHash: sha256Text(
        JSON.stringify({ focusedNodeId, records, revision: snapshot.revision }),
      ),
    });
    return contractSuccess(view);
  } catch (cause: unknown) {
    return accessibilityFailure(cause);
  }
}

/** Keep the plain-text accessibility view line-oriented without terminal escapes. */
function splitAccessibilityLines(value: string): readonly string[] {
  return value.split(/\r\n|\r|\n/u);
}

export const accessibility = Object.freeze({ openView: openAccessibilityView });

function validateProjectionInput(input: AccessibilityProjectionInput): void {
  if (input === null || typeof input !== "object")
    invalid("an accessibility projection input", "non-object");
  if (!Array.isArray(input.nodes) || input.nodes.length > MAX_NODES) {
    invalid(`at most ${MAX_NODES} accessibility nodes`, String(input.nodes?.length ?? "non-array"));
  }
  uint64(input.sessionGeneration, "session generation");
  uint64(input.revision, "revision");
  if (input.focusedNodeId !== null) uint64(input.focusedNodeId, "focused node ID");
}

function normalizeBounds(bounds: AccessibilitySourceBounds): AccessibilityNode["bounds"] {
  for (const value of [bounds.column, bounds.row, bounds.width, bounds.height]) {
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_DIMENSION) {
      invalid("non-negative cell bounds within the terminal dimension limit", String(value));
    }
  }
  return Object.freeze({ ...bounds, coordinateSpace: "surface-cells" as const });
}

function normalizeTextRange(range: AccessibilitySourceTextRange): AccessibilityNode["textRange"] {
  if (
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    range.end < range.start ||
    range.end > MAX_TEXT
  ) {
    invalid("an ordered text range within the accessibility text limit", "invalid range");
  }
  return Object.freeze({ start: range.start, end: range.end });
}

function uniqueActions(actions: readonly AccessibilityAction[]): readonly AccessibilityAction[] {
  const unique: AccessibilityAction[] = [];
  for (const action of actions) {
    if (!unique.includes(action)) unique.push(action);
  }
  return unique;
}

function normalizeRelationships(
  relationships: readonly bigint[],
  ids: ReadonlySet<string>,
): readonly string[] {
  return Object.freeze(
    relationships.map((entry) => {
      const relationshipId = uint64(entry, "relationship ID");
      if (!ids.has(relationshipId)) {
        reference("relationship IDs that name a projected node", relationshipId);
      }
      return relationshipId;
    }),
  );
}

function normalizeFocusedNodeId(
  focusedNodeId: bigint | null,
  ids: ReadonlySet<string>,
): string | null {
  if (focusedNodeId === null) return null;
  const normalized = uint64(focusedNodeId, "focused node ID");
  if (!ids.has(normalized)) {
    reference("a focused node ID that names a projected node", normalized);
  }
  return normalized;
}

function accessibilityText(
  name: string,
  value: string | null,
  description: string | null,
  text: string | undefined,
  sensitive: boolean,
): string {
  const supplied = sensitive || text === undefined ? "" : boundedText(text, "accessibility text");
  if (supplied !== "") return supplied;
  const parts = [boundedText(name, "accessibility name")];
  if (!sensitive && value !== null && value !== "")
    parts.push(boundedText(value, "accessibility value"));
  if (description !== null && description !== "") {
    parts.push(boundedText(description, "accessibility description"));
  }
  return parts.join(": ");
}

function accessibilityName(value: string): string {
  const bounded = boundedText(value, "accessibility name");
  if (bounded.trim().length === 0) invalid("a non-empty accessibility name", "empty");
  return bounded;
}

function boundedText(value: string, label: string): string {
  if (value.length > MAX_TEXT)
    invalid(`${label} no longer than ${MAX_TEXT} characters`, String(value.length));
  return value;
}

function uint64(value: bigint, label: string): string {
  if (typeof value !== "bigint" || value < 0n || value > UINT64_MAX) {
    invalid(`${label} as an unsigned 64-bit bigint`, String(value));
  }
  return String(value);
}

function freezeState(state: SemanticState): SemanticState {
  return Object.freeze({
    checked: state.checked,
    disabled: state.disabled,
    expanded: state.expanded,
    selected: state.selected,
  });
}

function invalid(expected: string, received: string): never {
  throw new AccessibilityInputError(expected, received);
}

class AccessibilityInputError extends Error {
  readonly code: "SYTUI_CROSS_REFERENCE_INVALID" | "SYTUI_SCHEMA_VALIDATION_FAILED";
  readonly expected: string;
  readonly received: string;

  constructor(
    expected: string,
    received: string,
    code:
      | "SYTUI_CROSS_REFERENCE_INVALID"
      | "SYTUI_SCHEMA_VALIDATION_FAILED" = "SYTUI_SCHEMA_VALIDATION_FAILED",
  ) {
    super(`invalid accessibility projection: ${received}`);
    this.name = "AccessibilityInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
  }
}

function reference(expected: string, received: string): never {
  throw new AccessibilityInputError(expected, received, "SYTUI_CROSS_REFERENCE_INVALID");
}

function accessibilityFailure(cause: unknown): ContractResult<never> {
  const isInput = cause instanceof AccessibilityInputError;
  return contractFailure({
    code: isInput ? cause.code : "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: [isInput ? cause.expected : "a valid accessibility projection"],
    received: [isInput ? cause.received : cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the semantic projection and retry",
    context: contractErrorContext({ contractId: "accessibility", contractRevision: "0.4" }),
  });
}
