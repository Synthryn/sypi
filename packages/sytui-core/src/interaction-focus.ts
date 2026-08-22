import { validateFocusScopeReplacement } from "./interaction-reconciliation.ts";
import {
  decimalId,
  errorRecord,
  failure,
  success,
  validIdentifier,
  type InteractionError,
  type InteractionResult,
  MAX_ESCAPE_ENTRIES,
  MAX_FOCUS_SCOPES,
  MAX_INTERACTION_TARGETS,
  type NodeId,
} from "./interaction-shared.ts";

export type FocusDirection = "down" | "left" | "next" | "previous" | "right" | "up";

export interface FocusScopeDefinition {
  readonly id: string;
  readonly nodeIds: readonly NodeId[];
  readonly modal?: boolean;
  /** Whether this scope is inert while another modal scope is active. */
  readonly inert?: boolean;
  readonly parentId?: string | null;
  readonly invokerId?: NodeId | null;
  readonly directional?: Readonly<Record<string, NodeId>>;
}

export type EscapeEntryKind =
  | "back"
  | "cancellable-operation"
  | "drag"
  | "editing"
  | "modal"
  | "transient";

export interface EscapeEntry {
  readonly id: string;
  readonly kind: EscapeEntryKind;
  readonly scopeId?: string;
}

export interface FocusState {
  readonly focusedNodeId: NodeId | null;
  readonly selectedNodeIds: readonly NodeId[];
  readonly activeScopeId: string;
  readonly modalScopeIds: readonly string[];
  readonly escapeIds: readonly string[];
}

export interface EscapeOutcome {
  readonly handled: boolean;
  readonly action: EscapeEntry | null;
}

const ESCAPE_RANK: Readonly<Record<EscapeEntryKind, number>> = Object.freeze({
  editing: 600,
  drag: 500,
  transient: 400,
  modal: 300,
  "cancellable-operation": 200,
  back: 100,
});

export class FocusManager {
  readonly #scopes = new Map<string, FocusScopeDefinition>();
  readonly #modalStack: string[] = [];
  readonly #modalInvokers = new Map<string, NodeId | null>();
  readonly #escapeStack: EscapeEntry[] = [];
  readonly #selected = new Set<string>();
  readonly #maxScopes: number;
  readonly #maxEscapeEntries: number;
  readonly #rootScopeId: string;
  #focusedNodeId: NodeId | null = null;
  #activeScopeId: string;

  constructor(
    options: Readonly<{
      readonly maxScopes?: number;
      readonly maxEscapeEntries?: number;
      readonly rootScopeId?: string;
    }> = {},
  ) {
    this.#maxScopes = Math.min(
      MAX_FOCUS_SCOPES,
      Math.max(1, Math.floor(options.maxScopes ?? MAX_FOCUS_SCOPES)),
    );
    this.#maxEscapeEntries = Math.min(
      MAX_ESCAPE_ENTRIES,
      Math.max(1, Math.floor(options.maxEscapeEntries ?? MAX_ESCAPE_ENTRIES)),
    );
    this.#rootScopeId = options.rootScopeId ?? "root";
    this.#activeScopeId = this.#rootScopeId;
    this.#scopes.set(
      this.#activeScopeId,
      Object.freeze({ id: this.#activeScopeId, nodeIds: Object.freeze([]) }),
    );
  }

  get limits(): Readonly<{ readonly maxScopes: number; readonly rootScopeId: string }> {
    return Object.freeze({ maxScopes: this.#maxScopes, rootScopeId: this.#rootScopeId });
  }

  get state(): FocusState {
    return Object.freeze({
      focusedNodeId: this.#focusedNodeId,
      selectedNodeIds: Object.freeze([...this.#selected].map((value) => BigInt(value))),
      activeScopeId: this.#activeScopeId,
      modalScopeIds: Object.freeze([...this.#modalStack]),
      escapeIds: Object.freeze(this.#escapeStack.map((entry) => entry.id)),
    });
  }

  /** Whether a node may receive input while the top modal scope is active. */
  allowsNode(nodeId: NodeId): boolean {
    const activeModalId = this.#modalStack.at(-1);
    return activeModalId === undefined || this.scopeForNode(nodeId)?.id === activeModalId;
  }

  /**
   * Validate and atomically replace the focus scopes emitted by a scene.
   * Stable scope IDs retain modal, selection, and focus state when their node
   * remains available; removed nodes fall back to the first node in the active
   * scope instead of leaving an invalid focus target behind.
   */
  replaceScopes(scopes: readonly FocusScopeDefinition[]): InteractionResult<boolean> {
    const currentRoot = this.#scopes.get(this.#rootScopeId);
    if (currentRoot === undefined) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope.replace",
          ["a registered root scope"],
          [this.#rootScopeId],
          "restore the configured root scope before replacing focus scopes",
        ),
      );
    }
    const checked = validateFocusScopeReplacement(
      scopes,
      this.#rootScopeId,
      currentRoot,
      MAX_INTERACTION_TARGETS,
      this.#maxScopes,
    );
    if (!checked.ok) return checked;

    const nextModalStack = this.#modalStack.filter((scopeId) => {
      const scope = checked.value.get(scopeId);
      return scope !== undefined && scope.modal === true;
    });
    const nextModalInvokers = new Map<string, NodeId | null>();
    for (const scopeId of nextModalStack) {
      const invoker = this.#modalInvokers.get(scopeId);
      nextModalInvokers.set(
        scopeId,
        this.#modalInvokers.has(scopeId)
          ? (invoker ?? null)
          : (checked.value.get(scopeId)?.invokerId ?? null),
      );
    }
    const previousActiveScope = this.#scopes.get(this.#activeScopeId);
    const previousModalId = this.#modalStack.at(-1);
    const previousInvoker =
      previousModalId !== undefined && this.#modalInvokers.has(previousModalId)
        ? (this.#modalInvokers.get(previousModalId) ?? null)
        : (previousActiveScope?.invokerId ?? null);
    const activeScopeId =
      nextModalStack.at(-1) ??
      (checked.value.has(this.#activeScopeId)
        ? this.#activeScopeId
        : (this.scopeForNodeIn(checked.value, this.#focusedNodeId)?.id ?? this.#rootScopeId));
    const activeScope = checked.value.get(activeScopeId) ?? checked.value.get(this.#rootScopeId);
    const focusedNodeId =
      activeScope !== undefined &&
      this.#focusedNodeId !== null &&
      activeScope.nodeIds.includes(this.#focusedNodeId)
        ? this.#focusedNodeId
        : activeScope !== undefined &&
            previousInvoker !== null &&
            activeScope.nodeIds.includes(previousInvoker)
          ? previousInvoker
          : (activeScope?.nodeIds[0] ?? null);
    const available = new Set<string>();
    for (const scope of checked.value.values()) {
      for (const nodeId of scope.nodeIds) available.add(decimalId(nodeId));
    }
    const nextSelected = [...this.#selected].filter((nodeId) => available.has(nodeId));
    const nextEscapeStack = this.#escapeStack.filter((entry) => {
      if (entry.scopeId !== undefined && !checked.value.has(entry.scopeId)) return false;
      return entry.kind !== "modal" || nextModalStack.includes(entry.scopeId ?? "");
    });

    this.#scopes.clear();
    for (const [scopeId, scope] of checked.value) this.#scopes.set(scopeId, scope);
    this.#modalStack.length = 0;
    this.#modalStack.push(...nextModalStack);
    this.#modalInvokers.clear();
    for (const [scopeId, invoker] of nextModalInvokers) {
      this.#modalInvokers.set(scopeId, invoker);
    }
    this.#escapeStack.length = 0;
    this.#escapeStack.push(...nextEscapeStack);
    this.#selected.clear();
    for (const nodeId of nextSelected) this.#selected.add(nodeId);
    this.#activeScopeId = activeScopeId;
    this.#focusedNodeId = focusedNodeId;
    return success(true);
  }

  registerScope(scope: FocusScopeDefinition): InteractionResult<boolean> {
    if (!validIdentifier(scope.id) || scope.nodeIds.length > MAX_INTERACTION_TARGETS) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope",
          ["a valid scope ID and bounded focusable node list"],
          [scope.id, String(scope.nodeIds.length)],
          "register a bounded semantic focus scope",
        ),
      );
    }
    if (this.#scopes.has(scope.id) || this.#scopes.size >= this.#maxScopes) {
      return failure(
        errorRecord(
          this.#scopes.has(scope.id) ? "interaction-focus-invalid" : "interaction-limit-exceeded",
          "interaction.focus.scope",
          [this.#scopes.has(scope.id) ? "an unused scope ID" : `at most ${this.#maxScopes} scopes`],
          [scope.id],
          "remove an inactive scope or use a bounded scope registry",
        ),
      );
    }
    const unique = new Set<string>(scope.nodeIds.map(decimalId));
    if (unique.size !== scope.nodeIds.length) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope",
          ["unique focusable node IDs"],
          [scope.id],
          "list each focusable node once in semantic source order",
        ),
      );
    }
    this.#scopes.set(
      scope.id,
      Object.freeze({
        ...scope,
        nodeIds: Object.freeze([...scope.nodeIds]),
        ...(scope.parentId === undefined ? {} : { parentId: scope.parentId }),
        ...(scope.invokerId === undefined ? {} : { invokerId: scope.invokerId }),
      }),
    );
    return success(true);
  }

  removeScope(scopeId: string): InteractionResult<boolean> {
    if (scopeId === this.#activeScopeId || this.#modalStack.includes(scopeId)) {
      return failure(
        errorRecord(
          "interaction-modal-invalid",
          "interaction.focus.scope.remove",
          ["an inactive scope"],
          [scopeId],
          "pop the active modal and restore focus before removing it",
        ),
      );
    }
    if (!this.#scopes.delete(scopeId)) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope.remove",
          ["an existing scope"],
          [scopeId],
          "inspect registered scopes before removing one",
        ),
      );
    }
    return success(true);
  }

  pushModal(scopeId: string, invokerId?: NodeId | null): InteractionResult<NodeId | null> {
    const scope = this.#scopes.get(scopeId);
    if (scope === undefined || scope.modal !== true || this.#modalStack.includes(scopeId)) {
      return failure(
        errorRecord(
          "interaction-modal-invalid",
          "interaction.focus.modal.push",
          ["a registered, modal, inactive scope"],
          [scopeId],
          "register a modal scope before pushing it",
        ),
      );
    }
    if (this.#escapeStack.length >= this.#maxEscapeEntries) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.focus.modal.push",
          [`at most ${this.#maxEscapeEntries} Escape entries`],
          [String(this.#escapeStack.length + 1)],
          "dismiss an existing Escape action before opening another modal",
        ),
      );
    }
    this.#modalStack.push(scopeId);
    this.#activeScopeId = scopeId;
    const restore = invokerId ?? scope.invokerId ?? this.#focusedNodeId;
    this.#modalInvokers.set(scopeId, restore);
    const first = scope.nodeIds[0] ?? null;
    this.#focusedNodeId = first;
    this.#escapeStack.push(Object.freeze({ id: `modal:${scopeId}`, kind: "modal", scopeId }));
    return success(restore);
  }

  popModal(): InteractionResult<NodeId | null> {
    const scopeId = this.#modalStack.pop();
    if (scopeId === undefined) {
      return failure(
        errorRecord(
          "interaction-modal-invalid",
          "interaction.focus.modal.pop",
          ["an active modal scope"],
          ["none"],
          "ignore Escape or close only when a modal is active",
        ),
      );
    }
    const modalEntry = this.#escapeStack.findIndex((entry) => entry.id === `modal:${scopeId}`);
    if (modalEntry >= 0) this.#escapeStack.splice(modalEntry, 1);
    const scope = this.#scopes.get(scopeId);
    const invoker = this.#modalInvokers.has(scopeId)
      ? (this.#modalInvokers.get(scopeId) ?? null)
      : scope?.invokerId;
    this.#modalInvokers.delete(scopeId);
    this.#activeScopeId = this.#modalStack.at(-1) ?? scope?.parentId ?? this.#rootScopeId;
    const active = this.#scopes.get(this.#activeScopeId);
    const restore =
      invoker !== undefined && invoker !== null && active?.nodeIds.includes(invoker) === true
        ? invoker
        : (active?.nodeIds[0] ?? null);
    this.#focusedNodeId = restore;
    return success(restore);
  }

  focus(nodeId: NodeId | null): InteractionResult<NodeId | null> {
    if (nodeId === null) {
      this.#focusedNodeId = null;
      return success(null);
    }
    const scope = this.scopeForNode(nodeId);
    if (scope === undefined || !this.allowedInActiveModal(scope.id)) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.set",
          ["a focusable node in the active scope"],
          [decimalId(nodeId)],
          "focus a visible node in the current modal scope",
        ),
      );
    }
    this.#focusedNodeId = nodeId;
    this.#activeScopeId = scope.id;
    return success(nodeId);
  }

  move(direction: FocusDirection): InteractionResult<NodeId | null> {
    const scope = this.#scopes.get(this.#activeScopeId);
    if (scope === undefined)
      return failure(this.focusError("interaction.focus.move", this.#activeScopeId));
    const directionalTarget =
      scope.directional?.[`${this.#focusedNodeId?.toString() ?? "none"}:${direction}`];
    if (
      directionalTarget !== undefined &&
      scope.nodeIds.some((nodeId) => nodeId === directionalTarget)
    ) {
      this.#focusedNodeId = directionalTarget;
      return success(directionalTarget);
    }
    const nodes = [...scope.nodeIds].filter(
      (nodeId) => this.allowedInActiveModal(scope.id) && nodeId >= 0n,
    );
    if (nodes.length === 0) return success(null);
    const current = this.#focusedNodeId === null ? -1 : nodes.indexOf(this.#focusedNodeId);
    const forward = direction === "next" || direction === "down" || direction === "right";
    const offset = forward ? 1 : -1;
    const index =
      current < 0
        ? forward
          ? 0
          : nodes.length - 1
        : (current + offset + nodes.length) % nodes.length;
    this.#focusedNodeId = nodes[index] ?? null;
    return success(this.#focusedNodeId);
  }

  select(nodeId: NodeId, selected: boolean): InteractionResult<readonly NodeId[]> {
    if (this.scopeForNode(nodeId) === undefined) {
      return failure(this.focusError("interaction.focus.select", decimalId(nodeId)));
    }
    const key = decimalId(nodeId);
    if (selected) this.#selected.add(key);
    else this.#selected.delete(key);
    return success(Object.freeze([...this.#selected].map((value) => BigInt(value))));
  }

  registerEscape(entry: EscapeEntry): InteractionResult<() => void> {
    if (
      !validIdentifier(entry.id) ||
      this.#escapeStack.some((candidate) => candidate.id === entry.id)
    ) {
      return failure(
        errorRecord(
          "interaction-modal-invalid",
          "interaction.escape.register",
          ["a unique escape entry ID"],
          [entry.id],
          "register each Escape action once",
        ),
      );
    }
    if (this.#escapeStack.length >= this.#maxEscapeEntries) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.escape.register",
          [`at most ${this.#maxEscapeEntries} Escape entries`],
          [String(this.#escapeStack.length + 1)],
          "remove a completed Escape action before registering another",
        ),
      );
    }
    const frozen = Object.freeze({ ...entry });
    this.#escapeStack.push(frozen);
    return success((): void => {
      const index = this.#escapeStack.indexOf(frozen);
      if (index >= 0) this.#escapeStack.splice(index, 1);
    });
  }

  handleEscape(): InteractionResult<EscapeOutcome> {
    let selected: EscapeEntry | undefined;
    for (const entry of this.#escapeStack) {
      if (
        selected === undefined ||
        ESCAPE_RANK[entry.kind] > ESCAPE_RANK[selected.kind] ||
        (ESCAPE_RANK[entry.kind] === ESCAPE_RANK[selected.kind] &&
          entry.id.localeCompare(selected.id) < 0)
      ) {
        selected = entry;
      }
    }
    if (selected === undefined) return success(Object.freeze({ handled: false, action: null }));
    const index = this.#escapeStack.indexOf(selected);
    if (index >= 0) this.#escapeStack.splice(index, 1);
    if (selected.kind === "modal" && selected.scopeId !== undefined) {
      const popped = this.popModal();
      if (!popped.ok) return failure(popped.error);
    }
    return success(Object.freeze({ handled: true, action: selected }));
  }

  private scopeForNode(nodeId: NodeId): FocusScopeDefinition | undefined {
    return this.scopeForNodeIn(this.#scopes, nodeId);
  }

  private scopeForNodeIn(
    scopes: ReadonlyMap<string, FocusScopeDefinition>,
    nodeId: NodeId | null,
  ): FocusScopeDefinition | undefined {
    if (nodeId === null) return undefined;
    const activeModalId = this.#modalStack.at(-1);
    if (activeModalId !== undefined) {
      const activeModal = scopes.get(activeModalId);
      if (activeModal?.nodeIds.some((candidate) => candidate === nodeId)) return activeModal;
    }
    for (const scope of scopes.values()) {
      if (scope.modal === true && scope.nodeIds.some((candidate) => candidate === nodeId)) {
        return scope;
      }
    }
    for (const scope of scopes.values()) {
      if (scope.nodeIds.some((candidate) => candidate === nodeId)) return scope;
    }
    return undefined;
  }

  private allowedInActiveModal(scopeId: string): boolean {
    const activeModal = this.#modalStack.at(-1);
    return activeModal === undefined || activeModal === scopeId;
  }

  private focusError(operation: string, value: string): InteractionError {
    return errorRecord(
      "interaction-focus-invalid",
      operation,
      ["a registered focusable node"],
      [value],
      "register the semantic focus scope before changing focus",
    );
  }
}
