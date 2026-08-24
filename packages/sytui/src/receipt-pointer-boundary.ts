import type { SytuiInputMouseEvent } from "./public-types.ts";
import { pointerAxis, pointerSign } from "./pointer-metadata.ts";

const MAX_POINTER_ID = 0x7fffffff;
const MAX_POINTER_CONTACTS = 16;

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
    ["cancel", "press", "release", "move", "wheel"] as const,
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
  const device = adapters.requiredEnum(
    adapters.optionalField(event, "device") ?? "mouse",
    ["mouse", "pen", "touch", "trackpad", "unknown"] as const,
    "pointer device",
  );
  const pointerId = optionalPointerId(adapters.optionalField(event, "pointerId"));
  const isPrimary = optionalBoolean(
    adapters.optionalField(event, "isPrimary"),
    true,
    "primary pointer",
  );
  const contactCount = optionalContactCount(adapters.optionalField(event, "contactCount"));
  const contactPolicy = adapters.requiredEnum(
    adapters.optionalField(event, "contactPolicy") ?? "single-primary",
    ["multi-contact", "single-primary"] as const,
    "pointer contact policy",
  );
  if (contactPolicy === "single-primary" && (contactCount !== 1 || !isPrimary)) {
    throw new TypeError("single-primary pointer policy requires one primary contact");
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
    device,
    pointerId,
    isPrimary,
    contactCount,
    contactPolicy,
    ...(deltaRow === undefined ? {} : { axis, deltaColumn, deltaRow }),
  });
}

function optionalPointerId(value: unknown): number {
  if (value === undefined) return 0;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_POINTER_ID
  ) {
    throw new TypeError("invalid pointer id");
  }
  return value;
}

function optionalBoolean(value: unknown, fallback: boolean, label: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new TypeError(`invalid ${label}`);
  return value;
}

function optionalContactCount(value: unknown): number {
  if (value === undefined) return 1;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_POINTER_CONTACTS
  ) {
    throw new TypeError("invalid pointer contact count");
  }
  return value;
}
