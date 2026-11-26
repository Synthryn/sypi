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

function withoutUnusable(
  admitted: Admitted,
  definitions: readonly ControlValue[],
): readonly ControlValue[] {
  const names = definitions.flatMap((tool) => {
    const declarations = object(tool)?.["functionDeclarations"];
    return Array.isArray(declarations) ? declarations.map(nameOf) : [nameOf(tool)];
  });
  // `wait` only follows background commands, so a run that cannot run commands never sees it.
  const dropped = new Set<ControlValue | undefined>([
    ...(admitted.tools.askUser === true ? [] : ["ask"]),
    ...(names.includes("command") ? [] : ["wait"]),
  ]);
  if (dropped.size === 0) return definitions;
  return definitions.flatMap<ControlValue>((tool) => {
    const descriptor = object(tool);
    const declarations = descriptor?.["functionDeclarations"];
    if (Array.isArray(declarations))
      return [
        {
          ...descriptor,
          functionDeclarations: declarations.filter((entry) => !dropped.has(nameOf(entry))),
        },
      ];
    return dropped.has(nameOf(tool)) ? [] : [tool];
  });
}

/**
 * Keep only host-owned read definitions, across native provider schema shapes, for a read-only
 * submission. Every run also loses the `ask` tool unless it may question the person, and `wait` unless it may run commands.
 */
export function readOnlyToolDefinitions(
  admitted: Admitted,
  offered: readonly ControlValue[],
): readonly ControlValue[] {
  const definitions = withoutUnusable(admitted, offered);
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
