import type { SytuiInputMouseEvent } from "./public-types.ts";
import { pointerAxis, pointerSign } from "./pointer-metadata.ts";

type RequiredEnum = <Value extends string | number | null>(
  value: unknown,
  allowed: readonly Value[],
  label: string,
) => Value;

export interface ReceiptMouseAdapters {
  readonly adaptInputModifiers: (
    value: unknown,
    label: string,
  ) => readonly ("shift" | "alt" | "ctrl" | "meta")[];
  readonly pointerCoordinate: (value: unknown, label: string) => number;
  readonly pointerDelta: (value: unknown, label: string) => number;
  readonly requiredEnum: RequiredEnum;
  readonly requiredField: (record: Record<string, unknown>, key: string) => unknown;
  readonly optionalField: (record: Record<string, unknown>, key: string) => unknown;
}

export function adaptInputMouseEvent(
  event: Record<string, unknown>,
  routeGeneration: string,
  adapters: ReceiptMouseAdapters,
): SytuiInputMouseEvent {
  const action = adapters.requiredEnum(
    adapters.requiredField(event, "action"),
    ["press", "release", "move", "wheel"] as const,
    "mouse action",
  );
  const deltaColumn =
    adapters.optionalField(event, "deltaColumn") === undefined
      ? 0
      : pointerSign(
          adapters.pointerDelta(adapters.requiredField(event, "deltaColumn"), "mouse column delta"),
        );
  const scalarDelta = adapters.requiredEnum(
    adapters.requiredField(event, "delta"),
    [-1, 0, 1] as const,
    "mouse delta",
  );
  const deltaRow =
    action === "wheel"
      ? adapters.optionalField(event, "deltaRow") === undefined
        ? scalarDelta
        : pointerSign(
            adapters.pointerDelta(adapters.requiredField(event, "deltaRow"), "mouse row delta"),
          )
      : undefined;
  const axis = deltaRow === undefined ? undefined : pointerAxis(deltaColumn, deltaRow);
  const suppliedAxis = adapters.optionalField(event, "axis");
  if (suppliedAxis !== undefined && suppliedAxis !== axis) {
    throw new TypeError("invalid mouse axis");
  }
  return Object.freeze({
    routeGeneration,
    type: "mouse",
    action,
    button: adapters.requiredEnum(
      adapters.requiredField(event, "button"),
      ["none", "primary", "middle", "secondary"] as const,
      "mouse button",
    ),
    column: adapters.pointerCoordinate(adapters.requiredField(event, "column"), "mouse column"),
    row: adapters.pointerCoordinate(adapters.requiredField(event, "row"), "mouse row"),
    delta: scalarDelta,
    modifiers: adapters.adaptInputModifiers(
      adapters.requiredField(event, "modifiers"),
      "mouse modifiers",
    ),
    ...(deltaRow === undefined ? {} : { axis, deltaColumn, deltaRow }),
  });
}
