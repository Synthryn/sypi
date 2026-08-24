import type { StyleState } from "./style.ts";
import type { SceneRenderInteraction } from "./render-artifacts.ts";

const UINT64_MAX = 18_446_744_073_709_551_615n;
const NODE_ID_PATTERN = /^(?:0|[1-9][0-9]*)$/u;

/** The interaction artifacts needed to derive stateful recipe predicates. */
export type StyleStateInteraction = Pick<SceneRenderInteraction, "parents" | "targets">;

/** Inputs that describe the committed interaction state for one frame. */
export interface StyleStateSnapshotInput {
  readonly interaction: StyleStateInteraction;
  readonly disabledNodeIds?: readonly (bigint | string)[];
  readonly focusedNodeId?: bigint | string | null;
  /** The committed hit owner, not necessarily the leaf hit target. */
  readonly hoveredNodeId?: bigint | string | null;
  readonly selectedNodeIds?: readonly (bigint | string)[];
  readonly activeNodeIds?: readonly (bigint | string)[];
}

/**
 * Immutable per-node state used while compiling recipes for a projected frame.
 * The record is keyed by canonical decimal node ID so it remains safe to pass
 * across the core/authoring boundary without retaining mutable interaction
 * registries or a second scene traversal.
 */
export interface StyleStateSnapshot {
  readonly focusedNodeId: bigint | null;
  /** The committed hit owner carrying the hover pseudo-class. */
  readonly hoveredNodeId: bigint | null;
  readonly selectedNodeIds: readonly bigint[];
  readonly activeNodeIds: readonly bigint[];
  readonly states: Readonly<Record<string, StyleState>>;
}

export type HoverOwnerInvalidationReason = "enter" | "leave" | "move" | "reset" | "unchanged";

/**
 * The bounded state transition emitted when a hit owner changes. A hover
 * transition can only repaint the previous and next owners, never the whole
 * scene. Hosts should commit the owner returned by their final hit test and
 * pass this projection into the next style snapshot.
 */
export interface HoverOwnerCommit {
  readonly previousOwnerId: bigint | null;
  readonly ownerId: bigint | null;
  readonly invalidationEpoch: bigint;
  readonly invalidatedNodeIds: readonly bigint[];
  readonly reason: HoverOwnerInvalidationReason;
}

/**
 * Tracks one committed pointer hover owner without retaining pointer
 * coordinates or hit regions. Its invalidation list is always bounded to two
 * node IDs, which lets a host repaint hover transitions without invalidating
 * an entire frame.
 */
export class HoverOwnerTracker {
  #ownerId: bigint | null = null;
  #invalidationEpoch = 0n;

  get ownerId(): bigint | null {
    return this.#ownerId;
  }

  get invalidationEpoch(): bigint {
    return this.#invalidationEpoch;
  }

  commit(ownerId: bigint | string | null | undefined): HoverOwnerCommit {
    return this.transition(optionalNodeId(ownerId, "hover owner ID"), false);
  }

  /** Commit a pointer leave; unlike reset this records a normal leave. */
  leave(): HoverOwnerCommit {
    return this.transition(null, false);
  }

  /** Clear hover after resize, route loss, or an interaction publication reset. */
  reset(): HoverOwnerCommit {
    return this.transition(null, true);
  }

  private transition(nextOwnerId: bigint | null, reset: boolean): HoverOwnerCommit {
    const previousOwnerId = this.#ownerId;
    if (previousOwnerId === nextOwnerId) {
      return freezeHoverCommit(
        previousOwnerId,
        nextOwnerId,
        this.#invalidationEpoch,
        [],
        reset ? "reset" : "unchanged",
      );
    }
    const invalidatedNodeIds =
      previousOwnerId === null || nextOwnerId === null || previousOwnerId === nextOwnerId
        ? previousOwnerId === null
          ? nextOwnerId === null
            ? []
            : [nextOwnerId]
          : [previousOwnerId]
        : [previousOwnerId, nextOwnerId];
    this.#invalidationEpoch = boundedIncrement(this.#invalidationEpoch, "hover invalidation epoch");
    this.#ownerId = nextOwnerId;
    const reason: HoverOwnerInvalidationReason = reset
      ? "reset"
      : previousOwnerId === null
        ? "enter"
        : nextOwnerId === null
          ? "leave"
          : "move";
    return freezeHoverCommit(
      previousOwnerId,
      nextOwnerId,
      this.#invalidationEpoch,
      invalidatedNodeIds,
      reason,
    );
  }
}

/**
 * Derive focus, focus-within, selection, active, and disabled state from the
 * committed interaction artifacts that already belong to the frame.
 */
export function createStyleStateSnapshot(input: StyleStateSnapshotInput): StyleStateSnapshot {
  const targets = new Map<string, boolean>();
  for (const target of input.interaction.targets) {
    const id = canonicalNodeId(target.nodeId, "interaction target node ID");
    if (targets.has(id)) throw new TypeError(`duplicate interaction target node ID ${id}`);
    targets.set(id, target.disabled);
  }

  const parents = new Map<string, string | null>();
  for (const parent of input.interaction.parents) {
    const childId = canonicalNodeId(parent.childId, "interaction parent child ID");
    if (parents.has(childId))
      throw new TypeError(`duplicate interaction parent for node ${childId}`);
    const parentId =
      parent.parentId === null
        ? null
        : canonicalNodeId(parent.parentId, "interaction parent node ID");
    if (!targets.has(childId))
      throw new TypeError(`interaction parent names unknown node ${childId}`);
    if (parentId !== null && !targets.has(parentId)) {
      throw new TypeError(`interaction parent names unknown node ${parentId}`);
    }
    parents.set(childId, parentId);
  }

  const focusedNodeId = optionalNodeId(input.focusedNodeId, "focused node ID");
  const focusedNodeKey = focusedNodeId?.toString(10) ?? null;
  if (focusedNodeKey !== null && !targets.has(focusedNodeKey)) {
    throw new TypeError(
      `focused node ID ${focusedNodeKey} is not in committed interaction targets`,
    );
  }
  const hoveredNodeId = optionalNodeId(input.hoveredNodeId, "hover owner ID");
  const hoveredNodeKey = hoveredNodeId?.toString(10) ?? null;
  if (hoveredNodeKey !== null && !targets.has(hoveredNodeKey)) {
    throw new TypeError(`hover owner ID ${hoveredNodeKey} is not in committed interaction targets`);
  }
  const selectedNodeIds = committedNodeIds(
    input.selectedNodeIds ?? [],
    targets,
    "selected node ID",
  );
  const activeNodeIds = committedNodeIds(input.activeNodeIds ?? [], targets, "active node ID");
  const disabledNodeIds = committedNodeIds(
    input.disabledNodeIds ?? [],
    targets,
    "disabled node ID",
  );
  const selected = new Set<string>(selectedNodeIds.map((id) => id.toString(10)));
  const active = new Set<string>(activeNodeIds.map((id) => id.toString(10)));
  const disabledNodeKeys = new Set<string>(disabledNodeIds.map((id) => id.toString(10)));
  const focusWithin = new Set<string>();
  if (focusedNodeId !== null) {
    let current: string | null = focusedNodeKey;
    const visited = new Set<string>();
    while (current !== null) {
      if (visited.has(current)) throw new TypeError(`interaction parent cycle at node ${current}`);
      visited.add(current);
      focusWithin.add(current);
      current = parents.get(current) ?? null;
    }
  }

  const states = Object.fromEntries(
    [...targets].map(([id, disabled]) => {
      const state: StyleState = Object.freeze({
        active: active.has(id),
        disabled: disabled || disabledNodeKeys.has(id),
        focus: id === focusedNodeKey,
        focusWithin: focusWithin.has(id),
        hover: id === hoveredNodeKey,
        selected: selected.has(id),
      });
      return [id, state] as const;
    }),
  );
  return Object.freeze({
    activeNodeIds: Object.freeze(activeNodeIds),
    focusedNodeId,
    hoveredNodeId,
    selectedNodeIds: Object.freeze(selectedNodeIds),
    states: Object.freeze(states),
  });
}

function freezeHoverCommit(
  previousOwnerId: bigint | null,
  ownerId: bigint | null,
  invalidationEpoch: bigint,
  invalidatedNodeIds: readonly bigint[],
  reason: HoverOwnerInvalidationReason,
): HoverOwnerCommit {
  return Object.freeze({
    invalidatedNodeIds: Object.freeze([...invalidatedNodeIds]),
    invalidationEpoch,
    ownerId,
    previousOwnerId,
    reason,
  });
}

function boundedIncrement(value: bigint, label: string): bigint {
  if (value >= UINT64_MAX) throw new RangeError(`${label} exhausted its uint64 range`);
  return value + 1n;
}

/** Read one node's state without exposing a mutable map to authoring code. */
export function styleStateForNode(
  snapshot: StyleStateSnapshot | undefined,
  nodeId: string | bigint,
): StyleState | undefined {
  if (snapshot === undefined) return undefined;
  return snapshot.states[canonicalNodeId(nodeId, "style state node ID")];
}

function committedNodeIds(
  values: readonly (bigint | string)[],
  targets: ReadonlyMap<string, boolean>,
  label: string,
): bigint[] {
  const ids: bigint[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const id = canonicalNodeId(value, label);
    if (seen.has(id)) continue;
    if (!targets.has(id))
      throw new TypeError(`${label} ${id} is not in committed interaction targets`);
    seen.add(id);
    ids.push(BigInt(id));
  }
  return ids;
}

function optionalNodeId(value: bigint | string | null | undefined, label: string): bigint | null {
  return value === undefined || value === null ? null : BigInt(canonicalNodeId(value, label));
}

function canonicalNodeId(value: bigint | string, label: string): string {
  if (typeof value === "bigint") {
    if (value < 0n || value > UINT64_MAX) throw new TypeError(`${label} is outside uint64 range`);
    return value.toString(10);
  }
  if (!NODE_ID_PATTERN.test(value)) throw new TypeError(`${label} must be a decimal uint64 string`);
  const normalized = BigInt(value);
  if (normalized > UINT64_MAX) throw new TypeError(`${label} is outside uint64 range`);
  return normalized.toString(10);
}
