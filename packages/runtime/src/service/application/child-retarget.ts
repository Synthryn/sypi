import { AddressError } from "../../addresses/types.ts";
import { bindingEffort, providerBindingForReferences } from "./provider-binding.ts";
import type { RuntimeContext } from "./context.ts";

/**
 * Moves an unfinished child to another model its profile allows, or to another effort of the model
 * it runs on, for its next attempt. The models are exactly those `RuntimeChildWork.retargetable`
 * offers; a name outside them is refused with the names that are allowed.
 */
export function retargetChild(
  ctx: RuntimeContext,
  childRunId: string,
  change: { model?: string; effort?: string },
): string {
  const target = ctx.childWork.retargetable(childRunId);
  if (target === undefined) throw new AddressError("the child is not running or queued");
  const bind = (ref: { credentialReference: string; modelReference: string }) =>
    providerBindingForReferences(ref.credentialReference, ref.modelReference, ctx.providers);
  const current = bind(target.current);
  if (current === undefined) throw new AddressError("the child's current model is unavailable");
  // An ACP agent acts outside SyPi's tools and grants: a child only stays on one it already runs on.
  const options = target.allowed.flatMap((ref) => {
    const binding = bind(ref);
    return binding === undefined || (binding.kind === "acp" && current.kind !== "acp")
      ? []
      : [{ ref, binding }];
  });
  const model = change.model ?? current.selection.model;
  const matching = options.filter(
    (option) =>
      option.binding.selection.model === model &&
      (change.effort === undefined || bindingEffort(option.binding) === change.effort),
  );
  // Moving to another model keeps the effort when that model offers it.
  const chosen =
    matching.find((option) => bindingEffort(option.binding) === bindingEffort(current)) ??
    matching[0];
  if (chosen === undefined) {
    const names = [...new Set(options.map((option) => option.binding.selection.model))];
    throw new AddressError(
      change.effort === undefined || change.model !== undefined
        ? `${model} is not a model this profile allows for the child; allowed: ${names.join(", ")}`
        : `${model} has no ${change.effort} effort configured for the child`,
    );
  }
  const effort = bindingEffort(chosen.binding) ?? null;
  try {
    ctx.childWork.retarget(childRunId, chosen.ref, effort);
  } catch (error) {
    throw new AddressError(error instanceof Error ? error.message : "the child cannot be moved");
  }
  return `${childRunId}: its next attempt runs on ${model}${effort === null ? "" : `, effort ${effort}`}`;
}
