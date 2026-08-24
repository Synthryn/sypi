import type { InputInteractionArtifactSnapshot } from "@sytui/host-node";
import type { SytuiRenderContext } from "./index.ts";

export function projectedHoverOwner(
  committedOwnerId: bigint | null,
  artifacts: InputInteractionArtifactSnapshot | null,
  context: SytuiRenderContext,
): bigint | null {
  if (
    artifacts === null ||
    !context.interaction.terminalFocused ||
    (context.reason === "refresh" && context.events.length === 0)
  )
    return null;
  const targetIds = new Set<string>(artifacts.targets.map((target) => target.nodeId.toString(10)));
  let ownerId =
    committedOwnerId !== null && targetIds.has(committedOwnerId.toString(10))
      ? committedOwnerId
      : null;
  context.events.forEach(({ event, pointer }) => {
    if (event.type === "resize" || (event.type === "focus" && !event.focused)) ownerId = null;
    else if (event.type === "mouse" && pointer !== null) ownerId = pointer.ownerId;
  });
  return ownerId !== null && targetIds.has(ownerId.toString(10)) ? ownerId : null;
}
