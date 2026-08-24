import {
  errorRecord,
  failure,
  normalizeModifiers,
  success,
  type InteractionResult,
  type KeyModifier,
  type PointerEventMetadata,
} from "./interaction-shared.ts";

const MAX_POINTER_COORDINATE = 1_000_000;
const MAX_POINTER_ID = 0x7fffffff;
const MAX_POINTER_CONTACTS = 16;

function validPointerPhase(value: PointerEventMetadata["phase"]): boolean {
  return (
    value === "cancel" ||
    value === "move" ||
    value === "press" ||
    value === "release" ||
    value === "wheel"
  );
}

function validPointerIdentity(
  pointerId: number,
  device: NonNullable<PointerEventMetadata["device"]>,
): boolean {
  return (
    Number.isSafeInteger(pointerId) &&
    pointerId >= 0 &&
    pointerId <= MAX_POINTER_ID &&
    (device === "mouse" ||
      device === "pen" ||
      device === "touch" ||
      device === "trackpad" ||
      device === "unknown")
  );
}

function validContactState(
  contactCount: number,
  contactPolicy: NonNullable<PointerEventMetadata["contactPolicy"]>,
  isPrimary: boolean,
): boolean {
  if (
    !Number.isSafeInteger(contactCount) ||
    contactCount < 1 ||
    contactCount > MAX_POINTER_CONTACTS
  ) {
    return false;
  }
  if (contactPolicy !== "multi-contact" && contactPolicy !== "single-primary") return false;
  return contactPolicy === "multi-contact" || (contactCount === 1 && isPrimary);
}

function validPointerModifiers(modifiers: readonly KeyModifier[]): boolean {
  return (
    modifiers.length <= 4 &&
    new Set<KeyModifier>(modifiers).size === modifiers.length &&
    modifiers.every(
      (modifier) =>
        modifier === "alt" || modifier === "control" || modifier === "meta" || modifier === "shift",
    )
  );
}

export function normalizePointerMetadata(
  metadata: PointerEventMetadata,
): InteractionResult<PointerEventMetadata> {
  const validPhase = validPointerPhase(metadata.phase);
  const validCoordinates =
    validPointerCoordinate(metadata.column) && validPointerCoordinate(metadata.row);
  const validDeltas =
    validPointerDelta(metadata.deltaColumn) && validPointerDelta(metadata.deltaRow);
  const pointerId = metadata.pointerId ?? 0;
  const device = metadata.device ?? "mouse";
  const isPrimary = metadata.isPrimary ?? true;
  const contactCount = metadata.contactCount ?? 1;
  const contactPolicy = metadata.contactPolicy ?? "single-primary";
  const modifiers = metadata.modifiers;
  if (
    !validPhase ||
    !validCoordinates ||
    !validDeltas ||
    !validPointerModifiers(modifiers) ||
    !validPointerIdentity(pointerId, device) ||
    !validContactState(contactCount, contactPolicy, isPrimary)
  ) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.command.pointer",
        ["bounded pointer phase, coordinates, deltas, and modifiers"],
        ["invalid pointer metadata"],
        "dispatch a normalized pointer sample from the active terminal host",
      ),
    );
  }
  return success(
    Object.freeze({
      phase: metadata.phase,
      column: metadata.column,
      row: metadata.row,
      deltaColumn: metadata.deltaColumn,
      deltaRow: metadata.deltaRow,
      modifiers: Object.freeze([...normalizeModifiers(modifiers)]),
      ...(metadata.pointerId === undefined ? {} : { pointerId }),
      ...(metadata.device === undefined ? {} : { device }),
      ...(metadata.isPrimary === undefined ? {} : { isPrimary }),
      ...(metadata.contactCount === undefined ? {} : { contactCount }),
      ...(metadata.contactPolicy === undefined ? {} : { contactPolicy }),
    }),
  );
}

function validPointerCoordinate(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_POINTER_COORDINATE;
}

function validPointerDelta(value: number): boolean {
  return Number.isSafeInteger(value) && Math.abs(value) <= MAX_POINTER_COORDINATE;
}
