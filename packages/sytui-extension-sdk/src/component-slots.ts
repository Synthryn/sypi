import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  isContractIdentifier,
  normalizeJsonValue,
  type ContractResult,
  type JsonObject,
  type JsonValue,
} from "@sytui/spec";

/** Maximum number of app-local slots admitted in one declarative scope. */
export const MAX_APP_LOCAL_COMPONENT_SLOTS = 256;

/** A component/slot address owned by one application instance. */
export interface ComponentSlotAddress<
  ComponentId extends string = string,
  SlotId extends string = string,
> {
  readonly componentId: ComponentId;
  readonly slotId: SlotId;
}

/**
 * Value-only declarative slot default. The host never executes a default or
 * treats it as a component factory.
 */
export interface AppLocalComponentSlot<
  ComponentId extends string = string,
  SlotId extends string = string,
> extends ComponentSlotAddress<ComponentId, SlotId> {
  readonly defaultValue: JsonValue;
}

/** Per-app value override for a declared slot. */
export interface AppLocalComponentSlotOverride<
  ComponentId extends string = string,
  SlotId extends string = string,
> extends ComponentSlotAddress<ComponentId, SlotId> {
  readonly value: JsonValue;
}

/** Input used to construct one app-local slot scope. */
export interface AppLocalComponentSlotScope {
  readonly slots: readonly AppLocalComponentSlot[];
  readonly overrides?: readonly AppLocalComponentSlotOverride[];
}

/** Value selected for a slot and whether it came from its default or override. */
export interface ResolvedComponentSlot<
  ComponentId extends string = string,
  SlotId extends string = string,
> extends ComponentSlotAddress<ComponentId, SlotId> {
  readonly value: JsonValue;
  readonly source: "default" | "override";
}

/** Parse a closed value-only app-local slot declaration. */
export function parseAppLocalComponentSlots(
  value: unknown,
): ContractResult<readonly AppLocalComponentSlot[]> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const entries = asArray(normalized.value);
  if (entries === null || entries.length > MAX_APP_LOCAL_COMPONENT_SLOTS) {
    return invalidSlots("at most 256 closed component slot declarations");
  }

  const slots: AppLocalComponentSlot[] = [];
  for (const entry of entries) {
    const object = asObject(entry);
    if (
      object === null ||
      !hasExactKeys(object, ["componentId", "defaultValue", "slotId"]) ||
      !isContractIdentifier(object["componentId"]) ||
      !isContractIdentifier(object["slotId"])
    ) {
      return invalidSlots("closed component and slot identifiers with a JSON default value");
    }
    const componentId = object["componentId"];
    const slotId = object["slotId"];
    if (slots.some((slot) => slot.componentId === componentId && slot.slotId === slotId)) {
      return invalidSlots("unique component and slot addresses");
    }
    slots.push(Object.freeze({ componentId, slotId, defaultValue: object["defaultValue"] }));
  }
  return contractSuccess(Object.freeze(slots));
}

/** Parse closed value-only overrides for one app-local slot scope. */
export function parseAppLocalComponentSlotOverrides(
  value: unknown,
): ContractResult<readonly AppLocalComponentSlotOverride[]> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const entries = asArray(normalized.value);
  if (entries === null || entries.length > MAX_APP_LOCAL_COMPONENT_SLOTS) {
    return invalidSlots("at most 256 closed component slot overrides");
  }

  const overrides: AppLocalComponentSlotOverride[] = [];
  for (const entry of entries) {
    const object = asObject(entry);
    if (
      object === null ||
      !hasExactKeys(object, ["componentId", "slotId", "value"]) ||
      !isContractIdentifier(object["componentId"]) ||
      !isContractIdentifier(object["slotId"])
    ) {
      return invalidSlots("closed component and slot identifiers with a JSON override value");
    }
    const componentId = object["componentId"];
    const slotId = object["slotId"];
    if (
      overrides.some(
        (override) => override.componentId === componentId && override.slotId === slotId,
      )
    ) {
      return invalidSlots("unique component and slot override addresses");
    }
    overrides.push(Object.freeze({ componentId, slotId, value: object["value"] }));
  }
  return contractSuccess(Object.freeze(overrides));
}

/** Parse one closed app-local scope containing declarations and optional overrides. */
export function parseAppLocalComponentSlotScope(
  value: unknown,
): ContractResult<AppLocalComponentSlotScope> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const object = asObject(normalized.value);
  if (
    object === null ||
    !Object.hasOwn(object, "slots") ||
    Object.keys(object).some((key) => key !== "slots" && key !== "overrides")
  ) {
    return invalidSlots("a closed app-local component slot scope");
  }
  const slots = parseAppLocalComponentSlots(object["slots"]);
  if (!slots.ok) return slots;
  const overrideValue = Object.hasOwn(object, "overrides") ? object["overrides"] : [];
  const overrides = parseAppLocalComponentSlotOverrides(overrideValue);
  if (!overrides.ok) return overrides;
  for (const override of overrides.value) {
    if (
      !slots.value.some(
        (slot) => slot.componentId === override.componentId && slot.slotId === override.slotId,
      )
    ) {
      return invalidSlots("overrides for declared component slot addresses");
    }
  }
  return contractSuccess(Object.freeze({ slots: slots.value, overrides: overrides.value }));
}

function invalidSlots(expected: string): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_MANIFEST_MALFORMED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: [expected],
    received: ["invalid app-local component slot scope"],
    remedy: "send closed value-only component slot declarations and overrides",
    context: contractErrorContext(),
  });
}

function asObject(value: JsonValue | undefined): JsonObject | null {
  return isObject(value) ? value : null;
}

function asArray(value: JsonValue | undefined): readonly JsonValue[] | null {
  return Array.isArray(value) ? value : null;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return (
    value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value)
  );
}

function hasExactKeys(object: JsonObject, expected: readonly string[]): boolean {
  const keys = Object.keys(object);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(object, key));
}
