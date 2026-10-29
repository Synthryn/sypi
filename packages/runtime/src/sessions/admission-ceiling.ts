import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ClientSubmitResult } from "./client-submit.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;

/** The host persists the requested ceiling with the frozen queue admission. */
export function isReadOnlySubmission(admitted: Admitted): boolean {
  return admitted.admission.receipt.queue?.enqueue.references["admissionCeiling"] === "read-only";
}

function object(value: ControlValue | undefined): ControlObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ControlObject)
    : undefined;
}

/** Keep only host-owned read definitions, across native provider schema shapes. */
export function readOnlyToolDefinitions(
  admitted: Admitted,
  definitions: readonly ControlValue[],
): readonly ControlValue[] {
  if (!isReadOnlySubmission(admitted)) return definitions;
  const permitted = (tool: ControlValue): boolean => {
    const descriptor = object(tool);
    const name =
      descriptor?.["name"] ??
      object(descriptor?.["function"])?.["name"] ??
      object(descriptor?.["toolSpec"])?.["name"];
    return (
      name === "read" ||
      name === "search" ||
      name === "workspace_search" ||
      name === "read_skill_resource"
    );
  };
  return definitions.flatMap<ControlValue>((tool) => {
    const descriptor = object(tool);
    const declarations = descriptor?.["functionDeclarations"];
    return Array.isArray(declarations)
      ? [{ ...descriptor, functionDeclarations: declarations.filter(permitted) }]
      : permitted(tool)
        ? [tool]
        : [];
  });
}
