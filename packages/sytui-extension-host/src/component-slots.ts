import { isContractIdentifier, normalizeJsonValue, type JsonObject } from "@sytui/spec";
import {
  parseAppLocalComponentSlotScope,
  type AppLocalComponentSlot,
  type AppLocalComponentSlotOverride,
  type ComponentSlotAddress,
  type ResolvedComponentSlot,
} from "@sytui/extension-sdk";

import { componentFailure, componentSuccess, type ComponentHostResult } from "./contracts.ts";

/**
 * A per-application resolver for declarative component slots.
 *
 * The scope owns its declarations and overrides; there is deliberately no
 * process-global registry or executable component factory in this seam.
 */
export interface ComponentSlotScope {
  readonly slots: readonly AppLocalComponentSlot[];
  readonly overrides: readonly AppLocalComponentSlotOverride[];
  resolve(address: ComponentSlotAddress): ComponentHostResult<ResolvedComponentSlot>;
}

/** Build one app-local scope from a closed, value-only declaration. */
export function createComponentSlotScope(value: unknown): ComponentHostResult<ComponentSlotScope> {
  const parsed = parseAppLocalComponentSlotScope(value);
  if (!parsed.ok) return invalidScope(parsed.error.code);
  const scope = parsed.value;
  return componentSuccess(
    Object.freeze({
      slots: scope.slots,
      overrides: scope.overrides ?? Object.freeze([]),
      resolve: (address: ComponentSlotAddress): ComponentHostResult<ResolvedComponentSlot> =>
        resolveSlot(scope.slots, scope.overrides ?? [], address),
    }),
  );
}

/**
 * Build a scope from declarations and overrides supplied by the owning app.
 * This convenience keeps defaults declarative while avoiding a shared store.
 */
export function createAppLocalComponentSlotScope(
  slots: unknown,
  overrides: unknown = [],
): ComponentHostResult<ComponentSlotScope> {
  return createComponentSlotScope({ slots, overrides });
}

function resolveSlot(
  slots: readonly AppLocalComponentSlot[],
  overrides: readonly AppLocalComponentSlotOverride[],
  address: ComponentSlotAddress,
): ComponentHostResult<ResolvedComponentSlot> {
  const normalized = normalizeJsonValue(address);
  if (!normalized.ok) return invalidAddress(normalized.error.code);
  const object = asObject(normalized.value);
  if (
    object === null ||
    !hasExactKeys(object, ["componentId", "slotId"]) ||
    !isContractIdentifier(object["componentId"]) ||
    !isContractIdentifier(object["slotId"])
  ) {
    return invalidAddress("malformed component slot address");
  }
  const componentId = object["componentId"];
  const slotId = object["slotId"];
  const slot = slots.find(
    (candidate) => candidate.componentId === componentId && candidate.slotId === slotId,
  );
  if (slot === undefined) {
    return componentFailure(
      "SYTUI_COMPONENT_INVALID_INPUT",
      "invalid-input",
      "component.slot.resolve",
      ["an address declared in the app-local slot scope"],
      [`${componentId}:${slotId}`],
      "declare the component slot before resolving it",
    );
  }
  const override = overrides.find(
    (candidate) => candidate.componentId === componentId && candidate.slotId === slotId,
  );
  return componentSuccess(
    Object.freeze({
      componentId,
      slotId,
      value: override === undefined ? slot.defaultValue : override.value,
      source: override === undefined ? "default" : "override",
    }),
  );
}

function invalidScope(received: string): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_INPUT",
    "invalid-input",
    "component.slot.scope",
    ["a closed app-local component slot scope with value-only defaults"],
    [received],
    "send a bounded scope declaration without executable values",
  );
}

function invalidAddress(received: string): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_INVALID_INPUT",
    "invalid-input",
    "component.slot.resolve",
    ["a closed component and slot identifier pair"],
    [received],
    "resolve a declared app-local component slot",
  );
}

function asObject(value: unknown): JsonObject | null {
  return isObject(value) ? value : null;
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(object: JsonObject, expected: readonly string[]): boolean {
  const keys = Object.keys(object);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(object, key));
}
