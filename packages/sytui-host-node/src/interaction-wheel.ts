import type { InputMouseEvent, InputParserEvent } from "./input-parser-types.ts";
import type { InteractionResult } from "@sytui/core";

export const MAX_COALESCED_WHEEL_EVENTS = 64;

export interface WheelAuthorization {
  readonly targetId: bigint;
  readonly ownerId: bigint;
}

/** Axis represented by the normalized terminal wheel reports we can coalesce. */
export type WheelAxis = "both" | "horizontal" | "vertical";

export interface WheelBurst {
  readonly events: readonly InputMouseEvent[];
  readonly axis: WheelAxis;
  /** Aggregate vertical delta; kept alongside the legacy `delta` spelling. */
  readonly deltaRow: number;
  readonly delta: number;
  readonly deltaColumn: number;
}

export function authorizedWheel(
  targetId: bigint,
  ownerId: bigint,
  allowed: boolean,
  enabled: (nodeId: bigint) => boolean,
): WheelAuthorization | null {
  if (!allowed || !enabled(targetId) || !enabled(ownerId)) return null;
  return Object.freeze({ targetId, ownerId });
}

export function pointerTargetEnabled(
  target:
    | Readonly<{
        readonly visible: boolean;
        readonly pointerEvents: "auto" | "none";
        readonly disabled: boolean;
      }>
    | undefined,
): boolean {
  return (
    target !== undefined && target.visible && target.pointerEvents === "auto" && !target.disabled
  );
}

export function createWheelBurst(
  events: readonly InputParserEvent[],
  start: number,
  authorize: (event: InputMouseEvent) => WheelAuthorization | null,
): WheelBurst | null {
  const first = events[start];
  if (
    first?.type !== "mouse" ||
    first.action !== "wheel" ||
    (first.delta === 0 && (first.deltaColumn ?? 0) === 0)
  )
    return null;
  const authorization = authorize(first);
  if (authorization === null) return null;

  const burst: InputMouseEvent[] = [first];
  const axis = wheelAxis(first);
  let delta = first.delta;
  let deltaColumn = first.deltaColumn ?? 0;
  for (
    let index = start + 1;
    index < events.length && burst.length < MAX_COALESCED_WHEEL_EVENTS;
    index += 1
  ) {
    const event = events[index];
    if (
      event?.type !== "mouse" ||
      event.action !== "wheel" ||
      (event.delta === 0 && (event.deltaColumn ?? 0) === 0) ||
      wheelAxis(event) !== axis ||
      !sameWheelDirection(first, event, axis) ||
      !sameWheelPosition(first, event)
    ) {
      break;
    }
    const nextAuthorization = authorize(event);
    if (
      nextAuthorization === null ||
      nextAuthorization.targetId !== authorization.targetId ||
      nextAuthorization.ownerId !== authorization.ownerId
    ) {
      break;
    }
    burst.push(event);
    delta += event.delta;
    deltaColumn += event.deltaColumn ?? 0;
  }
  return burst.length > 1
    ? Object.freeze({
        events: Object.freeze(burst),
        axis,
        deltaRow: delta,
        delta,
        deltaColumn,
      })
    : null;
}

export function expandWheelResult<Receipt>(
  burst: WheelBurst,
  result: InteractionResult<Receipt>,
  repeat: (event: InputMouseEvent, result: Receipt) => InteractionResult<Receipt>,
): readonly InteractionResult<Receipt>[] {
  if (!result.ok) return Object.freeze(burst.events.map(() => result));
  const results: InteractionResult<Receipt>[] = [result];
  for (const event of burst.events.slice(1)) results.push(repeat(event, result.value));
  return Object.freeze(results);
}

export function dispatchWheelBurst<Receipt>(
  burst: WheelBurst,
  dispatch: (
    event: InputMouseEvent,
    delta: number,
    deltaColumn: number,
  ) => InteractionResult<Receipt>,
  repeat: (event: InputMouseEvent, result: Receipt) => InteractionResult<Receipt>,
): readonly InteractionResult<Receipt>[] {
  const first = burst.events[0];
  return first === undefined
    ? Object.freeze([])
    : expandWheelResult(burst, dispatch(first, burst.delta, burst.deltaColumn), repeat);
}

export async function dispatchWheelBurstAsync<Receipt>(
  burst: WheelBurst,
  dispatch: (
    event: InputMouseEvent,
    delta: number,
    deltaColumn: number,
  ) => Promise<InteractionResult<Receipt>>,
  repeat: (
    event: InputMouseEvent,
    result: Receipt,
  ) => InteractionResult<Receipt> | Promise<InteractionResult<Receipt>>,
): Promise<readonly InteractionResult<Receipt>[]> {
  const first = burst.events[0];
  return first === undefined
    ? Object.freeze([])
    : expandWheelResultAsync(burst, await dispatch(first, burst.delta, burst.deltaColumn), repeat);
}

async function expandWheelResultAsync<Receipt>(
  burst: WheelBurst,
  result: InteractionResult<Receipt>,
  repeat: (
    event: InputMouseEvent,
    result: Receipt,
  ) => InteractionResult<Receipt> | Promise<InteractionResult<Receipt>>,
): Promise<readonly InteractionResult<Receipt>[]> {
  if (!result.ok) return Object.freeze(burst.events.map(() => result));
  const results: InteractionResult<Receipt>[] = [result];
  for (const event of burst.events.slice(1)) results.push(await repeat(event, result.value));
  return Object.freeze(results);
}

function sameWheelPosition(left: InputMouseEvent, right: InputMouseEvent): boolean {
  return (
    left.column === right.column &&
    left.row === right.row &&
    left.button === right.button &&
    left.routeGeneration === right.routeGeneration &&
    left.modifiers.length === right.modifiers.length &&
    left.modifiers.every((modifier, index) => modifier === right.modifiers[index])
  );
}

function wheelAxis(event: InputMouseEvent): WheelAxis {
  const horizontal = (event.deltaColumn ?? 0) !== 0;
  const vertical = event.delta !== 0;
  if (horizontal && vertical) return "both";
  return horizontal ? "horizontal" : "vertical";
}

function sameWheelDirection(
  first: InputMouseEvent,
  next: InputMouseEvent,
  axis: WheelAxis,
): boolean {
  if (axis === "horizontal") {
    return Math.sign(first.deltaColumn ?? 0) === Math.sign(next.deltaColumn ?? 0);
  }
  if (axis === "vertical") {
    return Math.sign(first.delta) === Math.sign(next.delta);
  }
  return (
    Math.sign(first.deltaColumn ?? 0) === Math.sign(next.deltaColumn ?? 0) &&
    Math.sign(first.delta) === Math.sign(next.delta)
  );
}
