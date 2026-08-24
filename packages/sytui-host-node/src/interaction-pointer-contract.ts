import type { InteractionError } from "@sytui/core";
import type { InputMouseEvent } from "./input-parser-types.ts";

export const MULTI_CONTACT_POINTER_ERROR: InteractionError = Object.freeze({
  code: "interaction-pointer-invalid",
  operation: "interaction.pointer.contact",
  expected: Object.freeze(["one primary pointer contact at a time"]),
  received: Object.freeze(["a multi-contact pointer sample"]),
  remedy: "route only the primary contact or add a host with explicit multi-contact support",
  severity: "error",
  redacted: true,
});

export function isSinglePrimaryPointer(event: InputMouseEvent): boolean {
  return (
    (event.contactPolicy ?? "single-primary") === "single-primary" &&
    (event.contactCount ?? 1) === 1 &&
    event.isPrimary !== false
  );
}
