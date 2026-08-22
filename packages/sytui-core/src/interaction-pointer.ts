import type {
  EventDispatchResult,
  EventDispatcher,
  InteractionInput,
  InteractionTarget,
} from "./interaction-events.ts";
import {
  decimalId,
  errorRecord,
  failure,
  success,
  type InteractionResult,
  type InteractionError,
  MAX_INTERACTION_TARGETS,
  type NodeId,
  type PointerButton,
} from "./interaction-shared.ts";

export type VisualLayer = "chrome" | "content" | "modal" | "popover" | "system";

const LAYER_RANK: Readonly<Record<VisualLayer, number>> = Object.freeze({
  content: 0,
  chrome: 1,
  popover: 2,
  modal: 3,
  system: 4,
});

export function visualLayerRank(layer: VisualLayer): number {
  return LAYER_RANK[layer];
}

export interface InteractionRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface HitRegion {
  readonly targetId: NodeId;
  readonly ownerId: NodeId;
  readonly rect: InteractionRect;
  readonly clipRect?: InteractionRect | null;
  readonly ownerSpan?: InteractionRect | null;
  readonly scrollOffset?: Readonly<{ readonly column: number; readonly row: number }>;
  readonly layer: VisualLayer;
  readonly paintOrder: number;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly disabled?: boolean;
}

export interface HitTestResult {
  readonly targetId: NodeId;
  readonly ownerId: NodeId;
  readonly column: number;
  readonly row: number;
  readonly visibleRect: InteractionRect;
  readonly layer: VisualLayer;
}

function finiteInteger(value: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value);
}

export function quantizeInteractionRect(rect: InteractionRect): InteractionResult<InteractionRect> {
  if (
    !finiteInteger(rect.column) ||
    !finiteInteger(rect.row) ||
    !finiteInteger(rect.width) ||
    !finiteInteger(rect.height) ||
    rect.width < 0 ||
    rect.height < 0
  ) {
    return failure(
      errorRecord(
        "interaction-hit-test-invalid",
        "interaction.rect",
        ["finite integer coordinates and non-negative dimensions"],
        [JSON.stringify(rect)],
        "quantize layout geometry before registering hit regions",
      ),
    );
  }
  return success(Object.freeze({ ...rect }));
}

function translateRect(
  rect: InteractionRect,
  offset: Readonly<{ readonly column: number; readonly row: number }>,
): InteractionRect {
  return {
    column: rect.column - offset.column,
    row: rect.row - offset.row,
    width: rect.width,
    height: rect.height,
  };
}

function intersectRect(left: InteractionRect, right: InteractionRect): InteractionRect {
  const column = Math.max(left.column, right.column);
  const row = Math.max(left.row, right.row);
  const rightColumn = Math.min(left.column + left.width, right.column + right.width);
  const bottomRow = Math.min(left.row + left.height, right.row + right.height);
  return {
    column,
    row,
    width: Math.max(0, rightColumn - column),
    height: Math.max(0, bottomRow - row),
  };
}

function contains(rect: InteractionRect, column: number, row: number): boolean {
  return (
    column >= rect.column &&
    row >= rect.row &&
    column < rect.column + rect.width &&
    row < rect.row + rect.height
  );
}

function isHigherHit(
  candidate: { readonly region: HitRegion; readonly visibleRect: InteractionRect },
  current: { readonly region: HitRegion; readonly visibleRect: InteractionRect },
): boolean {
  const layer = visualLayerRank(candidate.region.layer) - visualLayerRank(current.region.layer);
  if (layer !== 0) return layer > 0;
  const order = candidate.region.paintOrder - current.region.paintOrder;
  if (order !== 0) return order > 0;
  return decimalId(candidate.region.targetId).localeCompare(decimalId(current.region.targetId)) > 0;
}

export class HitTester {
  readonly #regions: HitRegion[] = [];
  readonly #maxRegions: number;

  constructor(options: Readonly<{ readonly maxRegions?: number }> = {}) {
    this.#maxRegions = Math.min(
      MAX_INTERACTION_TARGETS,
      Math.max(1, Math.floor(options.maxRegions ?? MAX_INTERACTION_TARGETS)),
    );
  }

  get limits(): Readonly<{ readonly maxRegions: number }> {
    return Object.freeze({ maxRegions: this.#maxRegions });
  }

  replace(regions: readonly HitRegion[]): InteractionResult<boolean> {
    if (regions.length > this.#maxRegions) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.hit-map.replace",
          [`at most ${this.#maxRegions} hit regions`],
          [String(regions.length)],
          "virtualize or split the hit map before replacing it",
        ),
      );
    }
    const checked: HitRegion[] = [];
    for (const region of regions) {
      if (region.targetId < 0n || region.ownerId < 0n) {
        return failure(
          errorRecord(
            "interaction-hit-test-invalid",
            "interaction.hit-map.replace",
            ["non-negative target and owner IDs"],
            [decimalId(region.targetId), decimalId(region.ownerId)],
            "derive hit ownership from admitted semantic nodes",
          ),
        );
      }
      const rect = quantizeInteractionRect(region.rect);
      if (!rect.ok) return rect;
      const clip =
        region.clipRect === undefined || region.clipRect === null
          ? null
          : quantizeInteractionRect(region.clipRect);
      if (clip !== null && !clip.ok) return clip;
      const ownerSpan =
        region.ownerSpan === undefined || region.ownerSpan === null
          ? null
          : quantizeInteractionRect(region.ownerSpan);
      if (ownerSpan !== null && !ownerSpan.ok) return ownerSpan;
      if (!Number.isSafeInteger(region.paintOrder) || region.paintOrder < 0) {
        return failure(
          errorRecord(
            "interaction-hit-test-invalid",
            "interaction.hit-map.replace",
            ["a non-negative safe integer paint order"],
            [String(region.paintOrder)],
            "use final paint traversal order instead of arbitrary z-index",
          ),
        );
      }
      if (
        region.scrollOffset !== undefined &&
        (!finiteInteger(region.scrollOffset.column) || !finiteInteger(region.scrollOffset.row))
      ) {
        return failure(
          errorRecord(
            "interaction-hit-test-invalid",
            "interaction.hit-map.replace",
            ["finite integer scroll offsets"],
            [JSON.stringify(region.scrollOffset)],
            "provide final quantized scroll offsets",
          ),
        );
      }
      checked.push(
        Object.freeze({
          ...region,
          rect: rect.value,
          clipRect: clip === null ? null : clip.value,
          ownerSpan: ownerSpan === null ? null : ownerSpan.value,
          ...(region.scrollOffset === undefined
            ? {}
            : { scrollOffset: Object.freeze({ ...region.scrollOffset }) }),
        }),
      );
    }
    this.#regions.length = 0;
    this.#regions.push(...checked);
    return success(true);
  }

  hitTest(column: number, row: number): InteractionResult<HitTestResult | null> {
    if (!finiteInteger(column) || !finiteInteger(row) || column < 0 || row < 0) {
      return failure(
        errorRecord(
          "interaction-hit-test-invalid",
          "interaction.hit-test",
          ["non-negative integer cell coordinates"],
          [String(column), String(row)],
          "send final quantized terminal cell coordinates",
        ),
      );
    }
    const matches: Array<{ readonly region: HitRegion; readonly visibleRect: InteractionRect }> =
      [];
    for (const region of this.#regions) {
      if (!region.visible || region.pointerEvents === "none" || region.disabled === true) continue;
      const translated =
        region.scrollOffset === undefined
          ? region.rect
          : translateRect(region.rect, region.scrollOffset);
      let visibleRect =
        region.clipRect === null || region.clipRect === undefined
          ? translated
          : intersectRect(translated, region.clipRect);
      if (region.ownerSpan !== null && region.ownerSpan !== undefined)
        visibleRect = intersectRect(visibleRect, region.ownerSpan);
      if (visibleRect.width > 0 && visibleRect.height > 0 && contains(visibleRect, column, row)) {
        matches.push({ region, visibleRect });
      }
    }
    let selected: { readonly region: HitRegion; readonly visibleRect: InteractionRect } | undefined;
    for (const candidate of matches) {
      if (selected === undefined || isHigherHit(candidate, selected)) selected = candidate;
    }
    return success(
      selected === undefined
        ? null
        : Object.freeze({
            targetId: selected.region.targetId,
            ownerId: selected.region.ownerId,
            column,
            row,
            visibleRect: Object.freeze(selected.visibleRect),
            layer: selected.region.layer,
          }),
    );
  }
}

export interface PointerOutcome {
  readonly targetId: NodeId | null;
  readonly ownerId: NodeId | null;
  readonly activated: boolean;
  readonly cancelled: boolean;
  readonly captured: boolean;
  readonly event: EventDispatchResult | null;
}

interface PointerState {
  readonly pressedTargetId: NodeId;
  readonly pressedOwnerId: NodeId;
  readonly button: PointerButton;
  capturedTargetId: NodeId | null;
}

export class PointerRouter {
  readonly #hitTester: HitTester;
  readonly #dispatcher: EventDispatcher;
  readonly #isTargetAllowed: (targetId: NodeId, ownerId: NodeId) => boolean;
  readonly #pointers = new Map<number, PointerState>();

  constructor(
    hitTester: HitTester,
    dispatcher: EventDispatcher,
    options: Readonly<{
      readonly isTargetAllowed?: (targetId: NodeId, ownerId: NodeId) => boolean;
    }> = {},
  ) {
    this.#hitTester = hitTester;
    this.#dispatcher = dispatcher;
    this.#isTargetAllowed = options.isTargetAllowed ?? (() => true);
  }

  press(
    input: Extract<InteractionInput, { readonly kind: "pointer" }>,
  ): InteractionResult<PointerOutcome> {
    if (input.phase !== "press") return failure(this.pointerError("press", input.phase));
    if (!validPointerId(input.pointerId) || this.#pointers.has(input.pointerId)) {
      return failure(this.pointerError("press", String(input.pointerId)));
    }
    const hit = this.#hitTester.hitTest(input.column, input.row);
    if (!hit.ok) return hit;
    const hitValue = this.allowedHit(hit.value);
    if (
      hitValue === null ||
      !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.targetId)) ||
      !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.ownerId))
    ) {
      return success(this.emptyPointerOutcome(false));
    }
    this.#pointers.set(input.pointerId, {
      pressedTargetId: hitValue.targetId,
      pressedOwnerId: hitValue.ownerId,
      button: input.button,
      capturedTargetId: null,
    });
    const event = this.#dispatcher.dispatch(hitValue.targetId, input);
    if (!event.ok) {
      this.#pointers.delete(input.pointerId);
      return event;
    }
    return success(
      Object.freeze({
        targetId: hitValue.targetId,
        ownerId: hitValue.ownerId,
        activated: false,
        cancelled: false,
        captured: false,
        event: event.value,
      }),
    );
  }

  release(
    input: Extract<InteractionInput, { readonly kind: "pointer" }>,
  ): InteractionResult<PointerOutcome> {
    if (input.phase !== "release") return failure(this.pointerError("release", input.phase));
    if (!validPointerId(input.pointerId)) {
      return failure(this.pointerError("release", String(input.pointerId)));
    }
    const state = this.#pointers.get(input.pointerId);
    if (state === undefined) return success(this.emptyPointerOutcome(true));
    this.#pointers.delete(input.pointerId);
    const hit = this.#hitTester.hitTest(input.column, input.row);
    if (!hit.ok) return hit;
    const hitValue = this.allowedHit(hit.value);
    if (
      state.capturedTargetId !== null &&
      !this.#isTargetAllowed(state.capturedTargetId, state.pressedOwnerId)
    ) {
      return success(this.emptyPointerOutcome(true));
    }
    const targetId = state.capturedTargetId ?? hitValue?.targetId ?? null;
    if (
      state.capturedTargetId === null &&
      (hitValue === null ||
        !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.targetId)) ||
        !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.ownerId)))
    ) {
      return success(this.emptyPointerOutcome(true));
    }
    const ownerId =
      state.capturedTargetId === null ? (hitValue?.ownerId ?? null) : state.pressedOwnerId;
    const activated =
      state.capturedTargetId === null &&
      ownerId === state.pressedOwnerId &&
      input.button === state.button &&
      hitValue !== null;
    if (targetId === null)
      return success(Object.freeze({ ...this.emptyPointerOutcome(true), cancelled: !activated }));
    const event = this.#dispatcher.dispatch(targetId, input);
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId,
        ownerId,
        activated,
        cancelled: !activated,
        captured: state.capturedTargetId !== null,
        event: event.value,
      }),
    );
  }

  move(
    input: Extract<InteractionInput, { readonly kind: "pointer" }>,
  ): InteractionResult<PointerOutcome> {
    if (input.phase !== "move") return failure(this.pointerError("move", input.phase));
    if (!validPointerId(input.pointerId)) {
      return failure(this.pointerError("move", String(input.pointerId)));
    }
    const state = this.#pointers.get(input.pointerId);
    const hit = this.#hitTester.hitTest(input.column, input.row);
    if (!hit.ok) return hit;
    const hitValue = this.allowedHit(hit.value);
    if (
      state?.capturedTargetId !== null &&
      state?.capturedTargetId !== undefined &&
      !this.#isTargetAllowed(state.capturedTargetId, state.pressedOwnerId)
    ) {
      return success(this.emptyPointerOutcome(false));
    }
    const targetId = state?.capturedTargetId ?? hitValue?.targetId ?? null;
    if (
      (state === undefined || state.capturedTargetId === null) &&
      (hitValue === null ||
        !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.targetId)) ||
        !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.ownerId)))
    ) {
      return success(this.emptyPointerOutcome(false));
    }
    if (targetId === null) return success(this.emptyPointerOutcome(false));
    const ownerId =
      state?.capturedTargetId === null || state === undefined
        ? (hitValue?.ownerId ?? null)
        : state.pressedOwnerId;
    const event = this.#dispatcher.dispatch(targetId, input);
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId,
        ownerId,
        activated: false,
        cancelled: false,
        captured: state?.capturedTargetId !== null && state !== undefined,
        event: event.value,
      }),
    );
  }

  capture(pointerId: number, targetId: NodeId): InteractionResult<boolean> {
    const state = validPointerId(pointerId) ? this.#pointers.get(pointerId) : undefined;
    if (
      state === undefined ||
      this.#dispatcher.getTarget(targetId) === undefined ||
      !this.#isTargetAllowed(targetId, state.pressedOwnerId)
    ) {
      return failure(this.pointerError("capture", "missing pointer or target"));
    }
    state.capturedTargetId = targetId;
    return success(true);
  }

  releaseCapture(pointerId: number): InteractionResult<boolean> {
    const state = validPointerId(pointerId) ? this.#pointers.get(pointerId) : undefined;
    if (state === undefined)
      return failure(this.pointerError("release-capture", "missing pointer"));
    state.capturedTargetId = null;
    return success(true);
  }

  cancel(pointerId: number): InteractionResult<PointerOutcome> {
    if (!validPointerId(pointerId)) return failure(this.pointerError("cancel", String(pointerId)));
    const state = this.#pointers.get(pointerId);
    if (state === undefined) return success(this.emptyPointerOutcome(true));
    this.#pointers.delete(pointerId);
    if (
      !this.#isTargetAllowed(state.capturedTargetId ?? state.pressedTargetId, state.pressedOwnerId)
    ) {
      return success(this.emptyPointerOutcome(true));
    }
    const event = this.#dispatcher.dispatch(state.capturedTargetId ?? state.pressedTargetId, {
      kind: "pointer",
      pointerId,
      phase: "cancel",
      column: 0,
      row: 0,
      gesture: "activate",
      button: state.button,
    });
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId: state.capturedTargetId ?? state.pressedTargetId,
        ownerId: state.pressedOwnerId,
        activated: false,
        cancelled: true,
        captured: state.capturedTargetId !== null,
        event: event.value,
      }),
    );
  }

  wheel(
    input: Extract<InteractionInput, { readonly kind: "wheel" }>,
  ): InteractionResult<PointerOutcome> {
    if (!validPointerId(input.pointerId)) {
      return failure(this.pointerError("wheel", String(input.pointerId)));
    }
    const hit = this.#hitTester.hitTest(input.column, input.row);
    if (!hit.ok) return hit;
    const hitValue = this.allowedHit(hit.value);
    if (
      hitValue === null ||
      !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.targetId)) ||
      !pointerTargetEnabled(this.#dispatcher.getTarget(hitValue.ownerId))
    ) {
      return success(this.emptyPointerOutcome(false));
    }
    const event = this.#dispatcher.dispatch(hitValue.targetId, input);
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId: hitValue.targetId,
        ownerId: hitValue.ownerId,
        activated: false,
        cancelled: false,
        captured: false,
        event: event.value,
      }),
    );
  }

  private emptyPointerOutcome(cancelled: boolean): PointerOutcome {
    return Object.freeze({
      targetId: null,
      ownerId: null,
      activated: false,
      cancelled,
      captured: false,
      event: null,
    });
  }

  private allowedHit(hit: HitTestResult | null): HitTestResult | null {
    return hit !== null && this.#isTargetAllowed(hit.targetId, hit.ownerId) ? hit : null;
  }

  private pointerError(operation: string, value: string): InteractionError {
    return errorRecord(
      "interaction-pointer-invalid",
      `interaction.pointer.${operation}`,
      ["a valid pointer lifecycle transition"],
      [value],
      "press a visible target before capture, release, or cancel",
    );
  }
}

function validPointerId(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function pointerTargetEnabled(target: InteractionTarget | undefined): boolean {
  return (
    target !== undefined && target.visible && target.pointerEvents === "auto" && !target.disabled
  );
}
