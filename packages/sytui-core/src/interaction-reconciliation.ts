import type {
  FocusScopeDefinition,
  InteractionError,
  InteractionResult,
  InteractionTarget,
} from "./interaction.ts";

type NodeId = bigint;

function decimalId(value: NodeId): string {
  return value.toString(10);
}

function validIdentifier(value: string): boolean {
  return /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(value);
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function errorRecord(
  code: InteractionError["code"],
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

export function validateTargetReplacement(
  targets: readonly InteractionTarget[],
  maxTargets: number,
): InteractionResult<readonly InteractionTarget[]> {
  if (targets.length > maxTargets) {
    return failure(
      errorRecord(
        "interaction-limit-exceeded",
        "interaction.target.replace",
        [`at most ${maxTargets} targets`],
        [String(targets.length)],
        "virtualize or split the target set before replacing it",
      ),
    );
  }
  const checked: InteractionTarget[] = [];
  const byKey = new Map<string, InteractionTarget>();
  for (const target of targets) {
    const key = decimalId(target.nodeId);
    if (target.nodeId < 0n || byKey.has(key)) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.target.replace",
          ["unique non-negative node IDs"],
          [key],
          "admit each semantic target once with a stable node ID",
        ),
      );
    }
    if (target.parentId !== null && target.parentId < 0n) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.target.replace",
          ["a null or non-negative parent ID"],
          [decimalId(target.parentId)],
          "connect targets to an admitted non-negative parent",
        ),
      );
    }
    const normalized = Object.freeze({ ...target, parentId: target.parentId ?? null });
    checked.push(normalized);
    byKey.set(key, normalized);
  }
  for (const target of checked) {
    const seen = new Set<string>();
    let parentId = target.parentId;
    while (parentId !== null) {
      const parentKey = decimalId(parentId);
      if (seen.has(parentKey)) {
        return failure(
          errorRecord(
            "interaction-target-invalid",
            "interaction.target.replace",
            ["an acyclic target parent graph"],
            [parentKey],
            "repair the semantic parent chain before replacing targets",
          ),
        );
      }
      seen.add(parentKey);
      const parent = byKey.get(parentKey);
      if (parent === undefined) {
        return failure(
          errorRecord(
            "interaction-target-invalid",
            "interaction.target.replace",
            ["every parent in the target set"],
            [parentKey],
            "admit the complete target ancestry before replacing targets",
          ),
        );
      }
      parentId = parent.parentId;
    }
  }
  return success(Object.freeze(checked));
}

function normalizeFocusScope(
  scope: FocusScopeDefinition,
  maxNodeIds: number,
): InteractionResult<FocusScopeDefinition> {
  if (!validIdentifier(scope.id) || scope.nodeIds.length > maxNodeIds) {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["a valid scope ID and bounded focusable node list"],
        [scope.id, String(scope.nodeIds.length)],
        "replace scopes with bounded semantic focus data",
      ),
    );
  }
  const nodeIds = new Set<string>();
  for (const nodeId of scope.nodeIds) {
    const key = decimalId(nodeId);
    if (nodeId < 0n || nodeIds.has(key)) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope.replace",
          ["unique non-negative focusable node IDs"],
          [scope.id, key],
          "list each focusable node once in semantic source order",
        ),
      );
    }
    nodeIds.add(key);
  }
  if (scope.parentId !== undefined && scope.parentId !== null && !validIdentifier(scope.parentId)) {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["a valid parent scope ID"],
        [scope.parentId],
        "connect a scope to an admitted parent or use null",
      ),
    );
  }
  if (scope.inert !== undefined && typeof scope.inert !== "boolean") {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["an optional boolean inert marker"],
        [String(scope.inert)],
        "mark only inactive scopes as inert",
      ),
    );
  }
  if (scope.invokerId !== undefined && scope.invokerId !== null && scope.invokerId < 0n) {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["a null or non-negative invoker node ID"],
        [decimalId(scope.invokerId)],
        "restore focus through a visible non-negative invoker",
      ),
    );
  }
  if (scope.directional !== undefined) {
    for (const [direction, nodeId] of Object.entries(scope.directional)) {
      if (nodeId < 0n || !nodeIds.has(decimalId(nodeId))) {
        return failure(
          errorRecord(
            "interaction-focus-invalid",
            "interaction.focus.scope.replace",
            [`direction ${direction} must target a node in its scope`],
            [scope.id, decimalId(nodeId)],
            "keep directional focus routes inside their declared scope",
          ),
        );
      }
    }
  }
  return success(
    Object.freeze({
      ...scope,
      nodeIds: Object.freeze([...scope.nodeIds]),
      ...(scope.inert === undefined ? {} : { inert: scope.inert }),
      ...(scope.parentId === undefined ? {} : { parentId: scope.parentId }),
      ...(scope.invokerId === undefined ? {} : { invokerId: scope.invokerId }),
      ...(scope.directional === undefined
        ? {}
        : { directional: Object.freeze({ ...scope.directional }) }),
    }),
  );
}

export function validateFocusScopeReplacement(
  scopes: readonly FocusScopeDefinition[],
  rootScopeId: string,
  currentRoot: FocusScopeDefinition,
  maxNodeIds: number,
  maxScopes: number,
): InteractionResult<ReadonlyMap<string, FocusScopeDefinition>> {
  const checked = new Map<string, FocusScopeDefinition>();
  for (const scope of scopes) {
    if (checked.has(scope.id)) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope.replace",
          ["unique scope IDs"],
          [scope.id],
          "replace each focus scope once per render",
        ),
      );
    }
    const normalized = normalizeFocusScope(scope, maxNodeIds);
    if (!normalized.ok) return normalized;
    checked.set(scope.id, normalized.value);
  }
  if (!checked.has(rootScopeId)) checked.set(rootScopeId, currentRoot);
  if (checked.size > maxScopes) {
    return failure(
      errorRecord(
        "interaction-limit-exceeded",
        "interaction.focus.scope.replace",
        [`at most ${maxScopes} scopes`],
        [String(checked.size)],
        "virtualize or split the focus scopes before replacing them",
      ),
    );
  }
  const root = checked.get(rootScopeId);
  if (root === undefined) {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["a registered root scope"],
        [rootScopeId],
        "include the configured root scope in the replacement",
      ),
    );
  }
  if (root.parentId !== undefined && root.parentId !== null) {
    return failure(
      errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["a root scope without a parent"],
        [rootScopeId],
        "remove the parent from the configured root scope",
      ),
    );
  }
  for (const scope of checked.values()) {
    const parentId = scope.parentId;
    if (parentId === undefined || parentId === null) continue;
    if (parentId === scope.id || checked.get(parentId) === undefined) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope.replace",
          ["a parent scope that exists and differs from the child"],
          [scope.id, parentId],
          "admit the complete acyclic focus-scope ancestry",
        ),
      );
    }
    const seen = new Set<string>([scope.id]);
    let current: string | null | undefined = parentId;
    while (current !== undefined && current !== null) {
      if (seen.has(current)) {
        return failure(
          errorRecord(
            "interaction-focus-invalid",
            "interaction.focus.scope.replace",
            ["an acyclic focus-scope parent graph"],
            [scope.id, current],
            "repair the focus-scope ancestry before replacing it",
          ),
        );
      }
      seen.add(current);
      current = checked.get(current)?.parentId;
    }
  }
  const invokerError = validateScopeInvokers(checked);
  if (invokerError !== undefined) return failure(invokerError);
  return success(checked);
}

function validateScopeInvokers(
  scopes: ReadonlyMap<string, FocusScopeDefinition>,
): InteractionError | undefined {
  const scopeForNode = new Map<string, string>();
  for (const scope of scopes.values()) {
    for (const nodeId of scope.nodeIds) {
      const key = decimalId(nodeId);
      if (!scopeForNode.has(key)) scopeForNode.set(key, scope.id);
    }
  }
  for (const scope of scopes.values()) {
    if (scope.invokerId === undefined || scope.invokerId === null) continue;
    const invokerKey = decimalId(scope.invokerId);
    if (scopeForNode.get(invokerKey) === undefined) {
      return errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["an invoker node admitted by a focus scope"],
        [scope.id, invokerKey],
        "include the invoker in the parent scope before opening the modal",
      );
    }
    if (
      scope.parentId !== undefined &&
      scope.parentId !== null &&
      !scopes.get(scope.parentId)?.nodeIds.some((nodeId) => decimalId(nodeId) === invokerKey)
    ) {
      return errorRecord(
        "interaction-focus-invalid",
        "interaction.focus.scope.replace",
        ["an invoker node in the declared parent scope"],
        [scope.id, scope.parentId, invokerKey],
        "restore focus through a node owned by the modal parent scope",
      );
    }
  }
  return undefined;
}
