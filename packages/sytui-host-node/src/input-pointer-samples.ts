import {
  MAX_INPUT_POINTER_CONTACTS,
  MAX_INPUT_POINTER_ID,
  type InputModifier,
  type InputMouseAction,
  type InputMouseButton,
  type InputPointerContactPolicy,
  type InputPointerDevice,
  type InputPointerSample,
} from "./input-parser-types.ts";

interface PointerSampleFailure {
  readonly ok: false;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

interface PointerSampleSuccess {
  readonly ok: true;
  readonly value: Readonly<{
    readonly action: InputMouseAction;
    readonly button: InputMouseButton;
    readonly column: number;
    readonly row: number;
    readonly delta: -1 | 0 | 1;
    readonly deltaColumn?: -1 | 0 | 1;
    readonly deltaRow?: -1 | 0 | 1;
    readonly modifiers: readonly InputModifier[];
    readonly device: InputPointerDevice;
    readonly pointerId: number;
    readonly isPrimary: boolean;
    readonly contactCount: number;
    readonly contactPolicy: InputPointerContactPolicy;
  }>;
}

export type PointerSampleNormalization = PointerSampleFailure | PointerSampleSuccess;

function pointerSign(value: number): -1 | 0 | 1 {
  return value < 0 ? -1 : value > 0 ? 1 : 0;
}

function validAction(value: InputMouseAction): boolean {
  return (
    value === "cancel" ||
    value === "move" ||
    value === "press" ||
    value === "release" ||
    value === "wheel"
  );
}

function validCoordinate(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
}

function validIdentity(pointerId: number, device: InputPointerDevice): boolean {
  return (
    Number.isSafeInteger(pointerId) &&
    pointerId >= 0 &&
    pointerId <= MAX_INPUT_POINTER_ID &&
    (device === "mouse" ||
      device === "pen" ||
      device === "touch" ||
      device === "trackpad" ||
      device === "unknown")
  );
}

function validModifiers(modifiers: readonly InputModifier[]): boolean {
  return (
    modifiers.length <= 4 &&
    new Set<InputModifier>(modifiers).size === modifiers.length &&
    modifiers.every(
      (modifier) =>
        modifier === "alt" || modifier === "ctrl" || modifier === "meta" || modifier === "shift",
    )
  );
}

function validContacts(
  contactCount: number,
  contactPolicy: InputPointerContactPolicy,
  isPrimary: boolean,
): boolean {
  if (
    !Number.isSafeInteger(contactCount) ||
    contactCount < 1 ||
    contactCount > MAX_INPUT_POINTER_CONTACTS
  ) {
    return false;
  }
  if (contactPolicy !== "multi-contact" && contactPolicy !== "single-primary") return false;
  return contactPolicy === "multi-contact" || (contactCount === 1 && isPrimary);
}

function validButton(value: InputMouseButton): boolean {
  return value === "none" || value === "primary" || value === "middle" || value === "secondary";
}

function validDeltas(deltaColumn: number, deltaRow: number): boolean {
  return Number.isSafeInteger(deltaColumn) && Number.isSafeInteger(deltaRow);
}

export function normalizePointerSample(sample: InputPointerSample): PointerSampleNormalization {
  const action = sample.action;
  const column = sample.column;
  const row = sample.row;
  const pointerId = sample.pointerId ?? 0;
  const device = sample.device ?? "mouse";
  const isPrimary = sample.isPrimary ?? true;
  const contactCount = sample.contactCount ?? 1;
  const contactPolicy = sample.contactPolicy ?? "single-primary";
  const modifiers = sample.modifiers ?? [];
  const deltaColumn = sample.deltaColumn ?? 0;
  const deltaRow = sample.deltaRow ?? sample.delta ?? 0;
  const button = sample.button ?? (action === "wheel" || action === "cancel" ? "none" : "primary");
  if (
    !validAction(action) ||
    !validCoordinate(column) ||
    !validCoordinate(row) ||
    !validIdentity(pointerId, device) ||
    typeof isPrimary !== "boolean" ||
    !validContacts(contactCount, contactPolicy, isPrimary) ||
    !validModifiers(modifiers) ||
    !validButton(button) ||
    !validDeltas(deltaColumn, deltaRow)
  ) {
    return {
      ok: false,
      expected: ["bounded pointer action, coordinates, identity, modifiers, and contact policy"],
      received: ["invalid native pointer sample"],
      remedy: "send one bounded primary pointer sample or label simultaneous contacts explicitly",
    };
  }
  const normalizedDeltaColumn = pointerSign(deltaColumn);
  const normalizedDeltaRow = pointerSign(deltaRow);
  return {
    ok: true,
    value: Object.freeze({
      action,
      button,
      column,
      row,
      delta: normalizedDeltaRow,
      ...(action === "wheel" || deltaColumn !== 0 ? { deltaColumn: normalizedDeltaColumn } : {}),
      ...(action === "wheel" ? { deltaRow: normalizedDeltaRow } : {}),
      modifiers: Object.freeze([...modifiers]),
      device,
      pointerId,
      isPrimary,
      contactCount,
      contactPolicy,
    }),
  };
}
