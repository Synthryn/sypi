import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type SceneRenderCommandTarget,
  type SceneRenderResult,
  type CommandDefinition,
  type FocusScopeDefinition,
  type HitRegion,
  type InteractionError,
  type InteractionResult,
  type InteractionTarget,
} from "@sytui/core";
import type { AccessibilitySnapshot, Uint64String } from "@sytui/spec";

export interface InputInteractionArtifacts {
  readonly hitRegions: readonly HitRegion[];
}

export interface InputInteractionArtifactLimits {
  readonly maxCommands: number;
  readonly maxBindings: number;
  readonly maxTargets: number;
  readonly maxScopes: number;
  readonly maxRegions: number;
  readonly rootScopeId: string;
}

/**
 * A complete renderer interaction publication. The registries remain owned by
 * the host, while this immutable snapshot keeps one render's metadata tied to
 * its hit map and lets adapters publish a replacement in one operation.
 */
export interface InputInteractionArtifactSnapshot extends InputInteractionArtifacts {
  readonly accessibility: AccessibilitySnapshot;
  readonly bindings: readonly CommandDefinition[];
  /** Maps registry IDs back to the authored scene action when IDs are scoped. */
  readonly commandTargets?: readonly SceneRenderCommandTarget[];
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly parents: readonly InputInteractionParent[];
  /** The scene revision rendered by the frame published with these artifacts. */
  readonly sceneRevision: Uint64String;
  /** The terminal UI session generation that owns this publication. */
  readonly sessionGeneration: Uint64String;
  readonly targets: readonly InteractionTarget[];
}

/**
 * A validated, not-yet-published render publication. Applications prepare a
 * complete interaction snapshot before writing its frame, then commit it only
 * after the terminal accepts that frame. The host rejects stale preparations.
 */
export interface InputInteractionArtifactPreparation {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly generation: number;
  readonly leaseToken?: symbol;
}

export interface InputInteractionParent {
  readonly childId: bigint;
  readonly parentId: bigint | null;
}

/**
 * Adapt one core render publication without rebuilding its interaction graph
 * in a host or framework adapter.
 */
export function createInputInteractionArtifactSnapshot(
  rendered: SceneRenderResult,
): InputInteractionArtifactSnapshot {
  return Object.freeze({
    accessibility: rendered.accessibility,
    bindings: rendered.bindings,
    commandTargets: rendered.commandTargets,
    focusOrder: rendered.focusOrder,
    focusScopes: rendered.focusScopes,
    hitRegions: rendered.hitRegions,
    parents: rendered.parents,
    sceneRevision: rendered.frame.sceneRevision,
    sessionGeneration: rendered.accessibility.sessionGeneration,
    targets: rendered.targets,
  });
}

export function createArtifactPreparation(
  artifacts: InputInteractionArtifactSnapshot,
  generation: number,
  leaseToken: symbol | undefined,
): InputInteractionArtifactPreparation {
  return Object.freeze({
    artifacts,
    generation,
    ...(leaseToken === undefined ? {} : { leaseToken }),
  });
}

export function isCompleteArtifactSnapshot(
  artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
): artifacts is InputInteractionArtifactSnapshot {
  return (
    "accessibility" in artifacts &&
    "bindings" in artifacts &&
    "focusOrder" in artifacts &&
    "focusScopes" in artifacts &&
    "parents" in artifacts &&
    "targets" in artifacts
  );
}

export function validateArtifactSnapshot(
  artifacts: InputInteractionArtifactSnapshot,
  limits: InputInteractionArtifactLimits,
): InteractionResult<boolean> {
  try {
    const commands = new CommandRegistry({
      maxBindings: limits.maxBindings,
      maxCommands: limits.maxCommands,
    }).replace(artifacts.bindings);
    if (!commands.ok) return commands;
    const targets = new EventDispatcher({ maxTargets: limits.maxTargets }).replaceTargets(
      artifacts.targets,
    );
    if (!targets.ok) return targets;
    const rootScopeId = limits.rootScopeId ?? rootScopeIdFor(artifacts.focusScopes);
    const scopes = new FocusManager({
      maxScopes: limits.maxScopes,
      rootScopeId,
    }).replaceScopes(artifacts.focusScopes);
    if (!scopes.ok) return scopes;
    const hits = new HitTester({ maxRegions: limits.maxRegions }).replace(artifacts.hitRegions);
    if (!hits.ok) return hits;
    return validateArtifactReferences(artifacts);
  } catch (cause: unknown) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.validate",
        ["a structurally valid interaction artifact snapshot"],
        [cause instanceof Error ? "invalid artifact value" : "unknown artifact value"],
        "derive a complete artifact snapshot from one committed scene",
      ),
    );
  }
}

export function rootScopeIdFor(scopes: readonly FocusScopeDefinition[]): string {
  return (
    scopes.find((scope) => scope.id === "root")?.id ??
    scopes.find((scope) => scope.parentId === undefined || scope.parentId === null)?.id ??
    "root"
  );
}

function validateArtifactReferences(
  artifacts: InputInteractionArtifactSnapshot,
): InteractionResult<boolean> {
  if (!isCanonicalUint64(artifacts.sceneRevision)) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["a canonical scene revision"],
        [artifacts.sceneRevision],
        "derive the artifact identity from the rendered CellFrame",
      ),
    );
  }
  if (!isCanonicalUint64(artifacts.sessionGeneration)) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["a canonical session generation"],
        [artifacts.sessionGeneration],
        "derive the artifact identity from the rendered SceneSnapshot",
      ),
    );
  }
  if (artifacts.accessibility.revision !== artifacts.sceneRevision) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["accessibility and artifact scene revisions to match"],
        [artifacts.accessibility.revision, artifacts.sceneRevision],
        "derive all complete artifacts from one rendered scene revision",
      ),
    );
  }
  if (artifacts.accessibility.sessionGeneration !== artifacts.sessionGeneration) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.identity",
        ["accessibility and artifact session generations to match"],
        [artifacts.accessibility.sessionGeneration, artifacts.sessionGeneration],
        "derive all complete artifacts from one terminal UI session",
      ),
    );
  }
  const targets = new Map<string, InteractionTarget>();
  for (const target of artifacts.targets) {
    if (typeof target.nodeId !== "bigint") {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.targets",
          ["bigint target IDs"],
          ["non-bigint target ID"],
          "preserve semantic node IDs as bigint values",
        ),
      );
    }
    targets.set(target.nodeId.toString(10), target);
  }

  const parents = new Map<string, bigint | null>();
  for (const parent of artifacts.parents) {
    if (typeof parent.childId !== "bigint") {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["bigint child IDs"],
          ["non-bigint child ID"],
          "derive parent metadata from the same semantic target set",
        ),
      );
    }
    const childKey = parent.childId.toString(10);
    if (!targets.has(childKey) || parents.has(childKey)) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["one parent record for every admitted target"],
          [childKey],
          "emit parent metadata once for each target in the scene",
        ),
      );
    }
    const target = targets.get(childKey);
    const targetParent = target?.parentId ?? null;
    if (parent.parentId !== targetParent) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.parents",
          ["parent metadata matching each target parentId"],
          [childKey],
          "derive target and parent registries from the same scene",
        ),
      );
    }
    parents.set(childKey, parent.parentId);
  }
  if (parents.size !== targets.size) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.parents",
        ["parent metadata for every target"],
        [String(parents.size), String(targets.size)],
        "emit a complete target ancestry with the artifact snapshot",
      ),
    );
  }

  const focusOrder = new Set<string>();
  for (const nodeId of artifacts.focusOrder) {
    const key = nodeId.toString(10);
    const target = targets.get(key);
    if (target === undefined || !target.focusable || target.disabled || focusOrder.has(key)) {
      return failure(
        artifactError(
          "interaction-focus-invalid",
          "interaction.artifacts.focus-order",
          ["unique enabled focusable targets"],
          [key],
          "derive focus order from enabled focusable targets",
        ),
      );
    }
    focusOrder.add(key);
  }
  for (const scope of artifacts.focusScopes) {
    for (const nodeId of scope.nodeIds) {
      const key = nodeId.toString(10);
      const target = targets.get(key);
      if (target === undefined || !target.focusable || target.disabled) {
        return failure(
          artifactError(
            "interaction-focus-invalid",
            "interaction.artifacts.focus-scope",
            ["scope nodes that are enabled focusable targets"],
            [scope.id, key],
            "derive focus scopes from the target interaction state",
          ),
        );
      }
    }
  }
  for (const binding of artifacts.bindings) {
    if (
      binding.targetId !== undefined &&
      binding.targetId !== null &&
      !targets.has(binding.targetId.toString(10))
    ) {
      return failure(
        artifactError(
          "interaction-command-invalid",
          "interaction.artifacts.bindings",
          ["command target IDs admitted by the target registry"],
          [binding.id],
          "derive command bindings and targets from one scene revision",
        ),
      );
    }
  }
  for (const region of artifacts.hitRegions) {
    if (!targets.has(region.targetId.toString(10)) || !targets.has(region.ownerId.toString(10))) {
      return failure(
        artifactError(
          "interaction-hit-test-invalid",
          "interaction.artifacts.hit-regions",
          ["hit targets and owners admitted by the target registry"],
          [region.targetId.toString(10), region.ownerId.toString(10)],
          "derive hit regions from the same target registry as input dispatch",
        ),
      );
    }
  }
  return validateHitOwnership(artifacts.hitRegions, parents);
}

function validateHitOwnership(
  regions: readonly HitRegion[],
  parents: ReadonlyMap<string, bigint | null>,
): InteractionResult<boolean> {
  for (const region of regions) {
    if (isDeclaredOwner(region.targetId, region.ownerId, parents)) continue;
    return failure(
      artifactError(
        "interaction-hit-test-invalid",
        "interaction.artifacts.hit-regions",
        ["hit owners that are the target or one of its admitted ancestors"],
        [region.targetId.toString(10), region.ownerId.toString(10)],
        "derive each hit owner from the target parent ancestry",
      ),
    );
  }
  return success(true);
}

function isDeclaredOwner(
  targetId: bigint,
  ownerId: bigint,
  parents: ReadonlyMap<string, bigint | null>,
): boolean {
  const seen = new Set<string>();
  let current: bigint | null = targetId;
  while (current !== null) {
    const key = current.toString(10);
    if (current === ownerId) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    current = parents.get(key) ?? null;
  }
  return false;
}

export function artifactError(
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

export function freezeArtifactSnapshot(
  artifacts: InputInteractionArtifactSnapshot,
): InputInteractionArtifactSnapshot {
  return deepCloneAndFreeze(artifacts, new WeakMap<object, object>());
}

function deepCloneAndFreeze<Value>(value: Value, seen: WeakMap<object, object>): Value;
function deepCloneAndFreeze(value: unknown, seen: WeakMap<object, object>): unknown {
  if (typeof value !== "object" || value === null) return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;

  if (Array.isArray(value)) {
    const clone: unknown[] = [];
    seen.set(value, clone);
    for (const item of value as readonly unknown[]) {
      clone.push(deepCloneAndFreeze(item, seen));
    }
    return Object.freeze(clone);
  }

  const clone: Record<string, unknown> = {};
  seen.set(value, clone);
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    Object.defineProperty(clone, key, {
      configurable: false,
      enumerable: descriptor.enumerable,
      value: deepCloneAndFreeze(descriptor.value, seen),
      writable: false,
    });
  }
  return Object.freeze(clone);
}

function isCanonicalUint64(value: string): boolean {
  return /^(?:0|[1-9][0-9]*)$/u.test(value) && BigInt(value) <= 18_446_744_073_709_551_615n;
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
