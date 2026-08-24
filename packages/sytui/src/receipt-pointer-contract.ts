import type { SytuiPointerContactPolicy, SytuiPointerDevice } from "./public-types.ts";

const MAX_POINTER_ID = 0x7fffffff;
const MAX_POINTER_CONTACTS = 16;

function isPointerDevice(value: unknown): value is SytuiPointerDevice {
  return (
    value === "mouse" ||
    value === "pen" ||
    value === "touch" ||
    value === "trackpad" ||
    value === "unknown"
  );
}

function isContactPolicy(value: unknown): value is SytuiPointerContactPolicy {
  return value === "multi-contact" || value === "single-primary";
}

export function adaptPointerIdentity(
  fields: Readonly<Record<string, unknown>>,
  label: string,
): Readonly<Record<string, unknown>> {
  const deviceField = fields.device;
  const pointerIdField = fields.pointerId;
  const primaryField = fields.isPrimary;
  const contactCountField = fields.contactCount;
  const contactPolicyField = fields.contactPolicy;
  if (
    deviceField === undefined &&
    pointerIdField === undefined &&
    primaryField === undefined &&
    contactCountField === undefined &&
    contactPolicyField === undefined
  ) {
    return {};
  }
  const device = deviceField ?? "mouse";
  if (!isPointerDevice(device)) throw new TypeError(`invalid ${label} device`);
  const pointerId = pointerIdField ?? 0;
  if (
    typeof pointerId !== "number" ||
    !Number.isSafeInteger(pointerId) ||
    pointerId < 0 ||
    pointerId > MAX_POINTER_ID
  ) {
    throw new TypeError(`invalid ${label} pointer id`);
  }
  const isPrimary = primaryField ?? true;
  if (typeof isPrimary !== "boolean") throw new TypeError(`invalid ${label} primary state`);
  const contactCount = contactCountField ?? 1;
  if (
    typeof contactCount !== "number" ||
    !Number.isSafeInteger(contactCount) ||
    contactCount < 1 ||
    contactCount > MAX_POINTER_CONTACTS
  ) {
    throw new TypeError(`invalid ${label} contact count`);
  }
  const contactPolicy = contactPolicyField ?? "single-primary";
  if (!isContactPolicy(contactPolicy)) throw new TypeError(`invalid ${label} contact policy`);
  if (contactPolicy === "single-primary" && (contactCount !== 1 || !isPrimary)) {
    throw new TypeError(`single-primary ${label} requires one primary contact`);
  }
  return { device, pointerId, isPrimary, contactCount, contactPolicy };
}
