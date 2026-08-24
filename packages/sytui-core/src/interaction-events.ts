import { validateTargetReplacement } from "./interaction-reconciliation.ts";
import type { VisualLayer } from "./interaction-pointer.ts";
import {
  decimalId,
  describeUnknown,
  errorRecord,
  failure,
  success,
  type InteractionError,
  type InteractionResult,
  MAX_INTERACTION_DEPTH,
  MAX_INTERACTION_TARGETS,
  type KeyModifier,
  type KeyStroke,
  type NodeId,
  type PointerButton,
  type PointerGesture,
  type PointerPhase,
} from "./interaction-shared.ts";

export type InteractionEventKind = "keyboard" | "pointer" | "programmatic" | "wheel";
export type InteractionEventPhase = "capture" | "target" | "bubble";

export interface InteractionTarget {
  readonly nodeId: NodeId;
  readonly parentId: NodeId | null;
  readonly layer: VisualLayer;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly focusable: boolean;
  readonly disabled: boolean;
}

export type InteractionInput =
  | Readonly<{ readonly kind: "keyboard"; readonly sequence: readonly KeyStroke[] }>
  | Readonly<{
      readonly kind: "pointer";
      readonly pointerId: number;
      readonly phase: Exclude<PointerPhase, "wheel">;
      readonly column: number;
      readonly row: number;
      readonly gesture: PointerGesture;
      readonly button: PointerButton;
      readonly modifiers?: readonly KeyModifier[];
    }>
  | Readonly<{
      readonly kind: "wheel";
      readonly pointerId: number;
      readonly column: number;
      readonly row: number;
      readonly deltaColumn: number;
      readonly deltaRow: number;
      readonly modifiers?: readonly KeyModifier[];
    }>
  | Readonly<{ readonly kind: "programmatic"; readonly commandId: string }>;

export interface SyntheticEventSnapshot {
  readonly kind: InteractionEventKind;
  readonly targetId: NodeId;
  readonly currentTargetId: NodeId;
  readonly phase: InteractionEventPhase;
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

export class SyntheticInteractionEvent {
  readonly kind: InteractionEventKind;
  readonly targetId: NodeId;
  readonly input: InteractionInput;
  #currentTargetId: NodeId;
  #phase: InteractionEventPhase = "capture";
  #defaultPrevented = false;
  #propagationStopped = false;
  #immediatePropagationStopped = false;

  constructor(kind: InteractionEventKind, targetId: NodeId, input: InteractionInput) {
    this.kind = kind;
    this.targetId = targetId;
    this.input = input;
    this.#currentTargetId = targetId;
  }

  get currentTargetId(): NodeId {
    return this.#currentTargetId;
  }

  get phase(): InteractionEventPhase {
    return this.#phase;
  }

  get defaultPrevented(): boolean {
    return this.#defaultPrevented;
  }

  get propagationStopped(): boolean {
    return this.#propagationStopped;
  }

  get immediatePropagationStopped(): boolean {
    return this.#immediatePropagationStopped;
  }

  preventDefault(): void {
    this.#defaultPrevented = true;
  }

  stopPropagation(): void {
    this.#propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.#immediatePropagationStopped = true;
    this.#propagationStopped = true;
  }

  snapshot(): SyntheticEventSnapshot {
    return Object.freeze({
      kind: this.kind,
      targetId: this.targetId,
      currentTargetId: this.currentTargetId,
      phase: this.phase,
      defaultPrevented: this.defaultPrevented,
      propagationStopped: this.propagationStopped,
      immediatePropagationStopped: this.immediatePropagationStopped,
    });
  }

  setCurrentTarget(nodeId: NodeId, phase: InteractionEventPhase): void {
    this.#currentTargetId = nodeId;
    this.#phase = phase;
    this.#immediatePropagationStopped = false;
  }
}

export type InteractionListener = (event: SyntheticInteractionEvent) => void;

interface ListenerBucket {
  readonly capture: InteractionListener[];
  readonly target: InteractionListener[];
  readonly bubble: InteractionListener[];
}

export interface EventDispatchResult {
  readonly event: SyntheticEventSnapshot;
  readonly path: readonly NodeId[];
}

export class EventDispatcher {
  readonly #targets = new Map<string, InteractionTarget>();
  readonly #listeners = new Map<string, ListenerBucket>();
  readonly #maxTargets: number;
  #listenerFailure: InteractionError | null = null;

  constructor(options: Readonly<{ readonly maxTargets?: number }> = {}) {
    this.#maxTargets = Math.min(
      MAX_INTERACTION_TARGETS,
      Math.max(1, Math.floor(options.maxTargets ?? MAX_INTERACTION_TARGETS)),
    );
  }

  get limits(): Readonly<{ readonly maxTargets: number }> {
    return Object.freeze({ maxTargets: this.#maxTargets });
  }

  registerTarget(target: InteractionTarget): InteractionResult<boolean> {
    const key = decimalId(target.nodeId);
    if (target.nodeId < 0n || this.#targets.has(key)) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.target.register",
          ["a unique non-negative node ID"],
          [key],
          "register each semantic target once",
        ),
      );
    }
    if (this.#targets.size >= this.#maxTargets) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.target.register",
          [`at most ${this.#maxTargets} targets`],
          [String(this.#targets.size + 1)],
          "remove an inactive target before registering another",
        ),
      );
    }
    this.#targets.set(key, Object.freeze({ ...target }));
    return success(true);
  }

  unregisterTarget(nodeId: NodeId): InteractionResult<boolean> {
    const deleted = this.#targets.delete(decimalId(nodeId));
    if (!deleted) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.target.unregister",
          ["an existing target"],
          [decimalId(nodeId)],
          "inspect registered targets before removing one",
        ),
      );
    }
    this.#listeners.delete(decimalId(nodeId));
    return success(true);
  }

  /**
   * Validate and atomically replace the target parent graph. Listener buckets
   * for stable node IDs survive the replacement; removed targets lose theirs.
   */
  replaceTargets(targets: readonly InteractionTarget[]): InteractionResult<boolean> {
    const checked = validateTargetReplacement(targets, this.#maxTargets);
    if (!checked.ok) return checked;
    const retainedListeners = new Map<string, ListenerBucket>();
    for (const target of checked.value) {
      const key = decimalId(target.nodeId);
      const bucket = this.#listeners.get(key);
      if (bucket !== undefined) retainedListeners.set(key, bucket);
    }
    this.#targets.clear();
    for (const target of checked.value) this.#targets.set(decimalId(target.nodeId), target);
    this.#listeners.clear();
    for (const [key, bucket] of retainedListeners) this.#listeners.set(key, bucket);
    this.#listenerFailure = null;
    return success(true);
  }

  addListener(
    nodeId: NodeId,
    phase: InteractionEventPhase,
    listener: InteractionListener,
  ): InteractionResult<() => void> {
    if (!this.#targets.has(decimalId(nodeId))) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.listener.add",
          ["a registered target"],
          [decimalId(nodeId)],
          "register the target before adding listeners",
        ),
      );
    }
    const key = decimalId(nodeId);
    const bucket = this.#listeners.get(key) ?? { capture: [], target: [], bubble: [] };
    bucket[phase].push(listener);
    this.#listeners.set(key, bucket);
    return success((): void => {
      const index = bucket[phase].indexOf(listener);
      if (index >= 0) bucket[phase].splice(index, 1);
    });
  }

  dispatch(targetId: NodeId, input: InteractionInput): InteractionResult<EventDispatchResult> {
    this.#listenerFailure = null;
    const targetKey = decimalId(targetId);
    if (!this.#targets.has(targetKey)) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.event.dispatch",
          ["a registered event target"],
          [targetKey],
          "hit-test or focus a visible registered target",
        ),
      );
    }
    const path: NodeId[] = [];
    const seen = new Set<string>();
    let current: NodeId | null = targetId;
    while (current !== null) {
      const key = decimalId(current);
      if (seen.has(key) || path.length >= MAX_INTERACTION_DEPTH) {
        return failure(
          errorRecord(
            "interaction-limit-exceeded",
            "interaction.event.dispatch",
            [`an acyclic target path of at most ${MAX_INTERACTION_DEPTH} nodes`],
            [key],
            "repair the semantic parent chain before dispatch",
          ),
        );
      }
      const target = this.#targets.get(key);
      if (target === undefined) {
        return failure(
          errorRecord(
            "interaction-target-invalid",
            "interaction.event.dispatch",
            ["every parent in the target path to be registered"],
            [key],
            "admit the complete target ancestry before dispatch",
          ),
        );
      }
      seen.add(key);
      path.push(current);
      current = target.parentId;
    }
    const event = new SyntheticInteractionEvent(input.kind, targetId, input);
    const capturePath: NodeId[] = [];
    for (let index = path.length - 1; index >= 0; index -= 1) {
      const nodeId = path[index];
      if (nodeId !== undefined) capturePath.push(nodeId);
    }
    for (const nodeId of capturePath) {
      if (nodeId === targetId) break;
      if (!this.invoke(nodeId, "capture", event)) break;
      if (event.propagationStopped) break;
    }
    if (!event.propagationStopped) this.invoke(targetId, "target", event);
    if (!event.propagationStopped) {
      for (const nodeId of path.slice(1)) {
        if (!this.invoke(nodeId, "bubble", event)) break;
        if (event.propagationStopped) break;
      }
    }
    if (this.#listenerFailure !== null) return failure(this.#listenerFailure);
    return success(Object.freeze({ event: event.snapshot(), path: Object.freeze(path) }));
  }

  getTarget(nodeId: NodeId): InteractionTarget | undefined {
    return this.#targets.get(decimalId(nodeId));
  }

  private invoke(
    nodeId: NodeId,
    phase: InteractionEventPhase,
    event: SyntheticInteractionEvent,
  ): boolean {
    const bucket = this.#listeners.get(decimalId(nodeId));
    if (bucket === undefined) return true;
    event.setCurrentTarget(nodeId, phase);
    for (const listener of bucket[phase]) {
      try {
        listener(event);
      } catch (cause: unknown) {
        this.#listenerFailure = errorRecord(
          "interaction-event-failed",
          "interaction.event.listener",
          ["a listener that completes without throwing"],
          [describeUnknown(cause)],
          "repair the listener before dispatching this event again",
        );
        event.stopImmediatePropagation();
        return false;
      }
      if (event.immediatePropagationStopped) return false;
    }
    return true;
  }
}
