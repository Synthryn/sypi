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

export function normalizePointerMetadata(
  metadata: PointerEventMetadata,
): InteractionResult<PointerEventMetadata> {
  const validPhase =
    metadata.phase === "cancel" ||
    metadata.phase === "move" ||
    metadata.phase === "press" ||
    metadata.phase === "release" ||
    metadata.phase === "wheel";
  const validCoordinates =
    validPointerCoordinate(metadata.column) && validPointerCoordinate(metadata.row);
  const validDeltas =
    validPointerDelta(metadata.deltaColumn) && validPointerDelta(metadata.deltaRow);
  const modifiers = metadata.modifiers;
  const validModifiers =
    modifiers.length <= 4 &&
    new Set<KeyModifier>(modifiers).size === modifiers.length &&
    modifiers.every(
      (modifier) =>
        modifier === "alt" || modifier === "control" || modifier === "meta" || modifier === "shift",
    );
  if (!validPhase || !validCoordinates || !validDeltas || !validModifiers) {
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
    }),
  );
}

function validPointerCoordinate(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_POINTER_COORDINATE;
}

function validPointerDelta(value: number): boolean {
  return Number.isSafeInteger(value) && Math.abs(value) <= MAX_POINTER_COORDINATE;
}
