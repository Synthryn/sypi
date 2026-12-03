import type { RuntimeControl } from "../../runtime/control.ts";
import type { PlanPhase } from "../../state/app-state.ts";

/**
 * The control whose prompts run on the Plan model role while plan mode is on (planning or waiting
 * for a decision) and `plan.useModelRole` is set; an approved plan, or a prompt that already names
 * a role, goes out as it was. The runtime uses the profile's own model while the role is unbound.
 */
export function withPlanRole(
  control: RuntimeControl,
  deps: { readonly phase: () => PlanPhase | undefined; readonly enabled: () => boolean },
): RuntimeControl {
  const send: RuntimeControl["send"] = (text, attachments, images, role) => {
    const phase = deps.phase();
    const planning = deps.enabled() && (phase === "planning" || phase === "review");
    return control.send(text, attachments, images, role ?? (planning ? "plan" : undefined));
  };
  return new Proxy(control, {
    get: (target, key) => (key === "send" ? send : Reflect.get(target, key)),
  });
}
