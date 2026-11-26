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

function nameOf(tool: ControlValue): ControlValue | undefined {
  const descriptor = object(tool);
  return (
    descriptor?.["name"] ??
    object(descriptor?.["function"])?.["name"] ??
    object(descriptor?.["toolSpec"])?.["name"]
  );
}

function withoutAsk(
  admitted: Admitted,
  definitions: readonly ControlValue[],
): readonly ControlValue[] {
  if (admitted.tools.askUser === true) return definitions;
  return definitions.flatMap<ControlValue>((tool) => {
    const descriptor = object(tool);
    const declarations = descriptor?.["functionDeclarations"];
    if (Array.isArray(declarations))
      return [
        {
          ...descriptor,
          functionDeclarations: declarations.filter((entry) => nameOf(entry) !== "ask"),
        },
      ];
    return nameOf(tool) === "ask" ? [] : [tool];
  });
}

/**
 * Keep only host-owned read definitions, across native provider schema shapes, for a read-only
 * submission. Every run also loses the `ask` tool unless it may question the person.
 */
export function readOnlyToolDefinitions(
  admitted: Admitted,
  offered: readonly ControlValue[],
): readonly ControlValue[] {
  const definitions = withoutAsk(admitted, offered);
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
