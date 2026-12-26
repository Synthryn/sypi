import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  tuneToolSchemas,
  withheldToolNames,
  WITHHOLDABLE_TOOLS,
} from "../agent/session-tool-definitions.ts";
import { unattendedRunsOf } from "../profiles/unattended.ts";
import type { ClientSubmitResult } from "./client-submit.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;

/**
 * The grants a pre-approved unattended run may act on, read from the profile the run was admitted
 * with (a later change of the setting reaches only later runs); `undefined` when the run is not
 * unattended, is read-only, or the runtime holds no grants to pre-approve.
 */
export function unattendedGrantIds(
  admission: Admitted["admission"],
  holdsGrants: boolean,
): ReadonlySet<string> | undefined {
  if (
    admission.receipt.queue?.enqueue.references["admissionCeiling"] !== "unattended" ||
    !holdsGrants
  )
    return undefined;
  const policy = unattendedRunsOf(
    admission.profile.profile.sections.pluginConfiguration.values["hostUnattended"],
  );
  return policy.mode === "pre-approved" ? new Set(policy.grantIds) : undefined;
}

export function isUnattendedSubmission(admitted: Admitted): boolean {
  return admitted.admission.receipt.queue?.enqueue.references["admissionCeiling"] === "unattended";
}

/** An unattended run is read-only unless its admitted profile pre-approved grants. */
export function isReadOnlySubmission(admitted: Admitted): boolean {
  const ceiling = admitted.admission.receipt.queue?.enqueue.references["admissionCeiling"];
  return (
    ceiling === "read-only" ||
    (ceiling === "unattended" &&
      unattendedGrantIds(admitted.admission, admitted.grantAuthority !== undefined) === undefined)
  );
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
  // A helper is offered only the core tools its role holds; the others would only be refused.
  const role = admitted.admission.receipt.queue?.enqueue.child?.snapshot.role;
  const held = role?.tools.flatMap((tool) => (tool.kind === "core" ? [tool.id] : []));
  const beyondRole = held
    ? WITHHOLDABLE_TOOLS.filter((name) => name !== "wait" && !held.includes(name))
    : [];
  // `wait` only follows background commands, so a run that cannot run commands never sees it.
  const dropped = new Set<ControlValue | undefined>([
    ...beyondRole,
    ...(admitted.tools.askUser === true ? [] : ["ask"]),
    ...(names.includes("command") && !beyondRole.includes("command") ? [] : ["wait"]),
    ...withheldToolNames(),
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
 * Keeps only host-owned read definitions, across native provider schema shapes, for a read-only
 * submission. Every run also loses the `ask` tool unless it may question the person, and `wait`
 * unless it may run commands.
 */
export function readOnlyToolDefinitions(
  admitted: Admitted,
  offered: readonly ControlValue[],
): readonly ControlValue[] {
  const definitions = tuneToolSchemas(withoutUnusable(admitted, offered));
  if (!isReadOnlySubmission(admitted)) return definitions;
  const permitted = (tool: ControlValue): boolean => {
    const name = nameOf(tool);
    return (
      name === "read" ||
      name === "search" ||
      name === "workspace_search" ||
      name === "glob" ||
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
