import { type ControlValue } from "./session-contract.ts";
import { invalid, array, id } from "./public-session-schema.ts";
import { nodes } from "./public-session-nodes.ts";
import { view, binding, snapshot, action } from "./public-session-views.ts";
import {
  type PublicParams,
  type PublicSnapshot,
  type PublicView,
  type PublicViewBinding,
} from "./public-session-methods.ts";
import { refuse, same, asWire } from "./public-session-errors.ts";

/** Verify correspondence only. A non-null handle is not evidence of current authority. */
export function validatePublicBindings(
  input: PublicSnapshot,
  bindings: readonly PublicViewBinding[],
): void {
  const current = snapshot(asWire(input));
  const checked = array(binding)(bindings as unknown as ControlValue);
  if (checked.length !== current.views.length) return invalid();
  const used = new Set<number>();
  for (const currentView of current.views) {
    if (!same(currentView.target.identity, current.identity)) return refuse("stale-identity");
    const index = checked.findIndex(
      (item, position) =>
        !used.has(position) &&
        same(item.target, currentView.target) &&
        same(item.execution, currentView.execution) &&
        same(item.scope, currentView.scope),
    );
    const local = checked[index];
    if (!local) return refuse("stale-target");
    used.add(index);
    const interactive = nodes(currentView.root).filter(
      (item) => item.kind === "button" || item.kind === "input" || item.kind === "choice",
    );
    if (
      local.actions.length !== interactive.length ||
      interactive.some((item) => !local.actions.some((entry) => entry.nodeId === item.nodeId))
    )
      return invalid();
  }
}

/** Check a supplied attachment-local binding without executing, consuming, or granting anything. */
export function matchPublicAction(
  input: PublicParams<"client.view.action">,
  attachmentId: string,
  currentView: PublicView,
  local: PublicViewBinding,
): void {
  const request = action(asWire(input));
  const descriptor = view(asWire(currentView));
  const admitted = binding(asWire(local));
  if (
    request.attachmentId !== id(attachmentId) ||
    !same(request.target, descriptor.target) ||
    !same(request.execution, descriptor.execution) ||
    !same(request.scope, descriptor.scope) ||
    !same(admitted.target, descriptor.target) ||
    !same(admitted.execution, descriptor.execution) ||
    !same(admitted.scope, descriptor.scope)
  )
    return refuse("stale-target");
  const handle = admitted.actions.find((entry) => entry.nodeId === request.nodeId)?.handle;
  if (!handle || handle.actionId !== request.actionId || handle.actionNonce !== request.actionNonce)
    return refuse("nonce-mismatch");
  const control = nodes(descriptor.root).find((item) => item.nodeId === request.nodeId);
  if (!control) return refuse("stale-target");
  if (control.kind === "button" && request.value.kind === "press") return;
  const value = request.value;
  if (
    control.kind === "choice" &&
    value.kind === "choice" &&
    control.options.some((option) => option.id === value.optionId)
  )
    return;
  if (
    control.kind === "input" &&
    request.value.kind === "input" &&
    Buffer.byteLength(request.value.text, "utf8") <= control.maxBytes
  )
    return;
  return invalid();
}
