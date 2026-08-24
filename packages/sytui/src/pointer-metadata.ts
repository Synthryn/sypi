import type {
  SytuiActionPointerMetadata,
  SytuiCommandInvocation,
  SytuiInputMouseEvent,
  SytuiInputPointerEvent,
  SytuiPointerAxis,
  SytuiPointerMetadata,
} from "./public-types.ts";

/** Determine the active wheel axis without discarding diagonal samples. */
export function pointerAxis(deltaColumn: number, deltaRow: number): SytuiPointerAxis {
  const horizontal = deltaColumn !== 0;
  const vertical = deltaRow !== 0;
  if (horizontal && vertical) return "both";
  if (horizontal) return "horizontal";
  if (vertical) return "vertical";
  return "none";
}

/** Reduce an aggregated command delta for the controller's one-step mouse shape. */
export function pointerSign(value: number): -1 | 0 | 1 {
  return value < 0 ? -1 : value > 0 ? 1 : 0;
}

/**
 * Fill the lossless wheel fields before a public mouse callback sees a host
 * event. Legacy host events only carry `delta`; it is the vertical delta.
 */
export function normalizePublicMouseEvent(event: SytuiInputMouseEvent): SytuiInputPointerEvent {
  const pointer = {
    ...event,
    device: event.device ?? "mouse",
    pointerId: event.pointerId ?? 0,
    isPrimary: event.isPrimary ?? true,
    contactCount: event.contactCount ?? 1,
    contactPolicy: event.contactPolicy ?? "single-primary",
  };
  if (event.action !== "wheel") return Object.freeze(pointer);
  const deltaColumn = event.deltaColumn ?? 0;
  const deltaRow = event.deltaRow ?? event.delta;
  return Object.freeze({
    ...pointer,
    axis: pointerAxis(deltaColumn, deltaRow),
    deltaColumn,
    deltaRow,
  });
}

/** Add the derived wheel axis to an internal command before public callbacks. */
export function normalizePublicCommandInvocation(
  invocation: SytuiCommandInvocation,
): SytuiCommandInvocation {
  const pointer = invocation.pointer;
  if (pointer === undefined || pointer.phase !== "wheel") return invocation;
  const normalized = normalizePointer(pointer);
  return Object.freeze({ ...invocation, pointer: normalized });
}

/** Preserve complete wheel fields in action contexts without changing drag shape. */
export function actionPointerWheelFields(
  pointer: SytuiPointerMetadata,
): Pick<SytuiActionPointerMetadata, "axis" | "deltaColumn" | "deltaRow"> | undefined {
  if (pointer.phase !== "wheel") return undefined;
  const normalized = normalizePointer(pointer);
  return {
    axis: normalized.axis,
    deltaColumn: normalized.deltaColumn,
    deltaRow: normalized.deltaRow,
  };
}

function normalizePointer(pointer: SytuiPointerMetadata): SytuiPointerMetadata {
  return Object.freeze({
    ...pointer,
    ...(pointer.phase === "wheel"
      ? { axis: pointerAxis(pointer.deltaColumn, pointer.deltaRow) }
      : {}),
  });
}
