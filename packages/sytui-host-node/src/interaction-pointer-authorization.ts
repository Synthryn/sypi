import { MAX_INTERACTION_DEPTH, type EventDispatcher, type FocusManager } from "@sytui/core";

type FocusLookup = Pick<FocusManager, "allowsNode">;
type TargetLookup = Pick<EventDispatcher, "getTarget">;

/**
 * Permit a hit target only when it belongs to the currently active modal tree.
 * Modal focus roots also authorize their non-focusable backdrop descendants.
 */
export function isPointerTargetAllowed(
  focus: FocusLookup,
  dispatcher: TargetLookup,
  targetId: bigint,
  ownerId: bigint,
): boolean {
  return (
    isInActiveModalTree(focus, dispatcher, targetId) ||
    isInActiveModalTree(focus, dispatcher, ownerId)
  );
}

function isInActiveModalTree(
  focus: FocusLookup,
  dispatcher: TargetLookup,
  nodeId: bigint | null,
  depth = 0,
): boolean {
  if (nodeId === null || depth >= MAX_INTERACTION_DEPTH) return false;
  const target = dispatcher.getTarget(nodeId);
  if (focus.allowsNode(nodeId)) return true;
  if (target?.layer === "modal" && target.focusable) return false;
  return isInActiveModalTree(focus, dispatcher, target?.parentId ?? null, depth + 1);
}
