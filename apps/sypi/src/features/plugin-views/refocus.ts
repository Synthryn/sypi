import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";

/** The control a person pressed in a panel, so the panel's next view can hand it the keyboard back. */
export interface PendingFocus {
  /** Which panel: the package and its view. A republished view keeps these, a delivery id may change. */
  readonly panel: string;
  readonly nodeId: string;
  /** Every button of the view that was pressed in, in reading order. */
  readonly order: readonly string[];
  /** Every group of the view that was pressed in: one the next view adds is new content to go to. */
  readonly groups: readonly string[];
  readonly at: number;
  /** A live field: the keyboard goes back to it, whatever else the new view added. */
  readonly live?: true;
  /** Views still to come before this one's own answer (the typed fields sent first): each only refocuses. */
  readonly more?: number;
}

/** A press that never brings a new view must not take the keyboard from whatever the person moved to since. */
export const REFOCUS_WINDOW_MS = 10_000;

export const buttonIds = (node: PublicClientNode): readonly string[] =>
  node.kind === "group"
    ? node.children.flatMap(buttonIds)
    : node.kind === "button"
      ? [node.nodeId]
      : [];

/**
 * The button of the new view to focus: the pressed one when it is still there, else the nearest
 * survivor (the one after it first, then the one before), else the first button.
 */
export function refocusTarget(
  pending: PendingFocus,
  present: readonly string[],
): string | undefined {
  if (present.includes(pending.nodeId)) return pending.nodeId;
  const at = pending.order.indexOf(pending.nodeId);
  for (let step = 1; step < pending.order.length; step++) {
    for (const id of [pending.order[at + step], pending.order[at - step]])
      if (id !== undefined && present.includes(id)) return id;
  }
  return present[0];
}

export const groupIds = (node: PublicClientNode): readonly string[] =>
  node.kind === "group" ? [node.nodeId, ...node.children.flatMap(groupIds)] : [];

/** The fields and buttons under `node`, in reading order. */
const controlIds = (node: PublicClientNode): readonly string[] =>
  node.kind === "group"
    ? node.children.flatMap(controlIds)
    : node.kind === "button" || node.kind === "input"
      ? [node.nodeId]
      : [];

/**
 * Where a press that made new content should leave the keyboard: the first field or button of the
 * first group the view did not have (a form that opened, a card waiting for approval), when one of
 * them is on screen (`present`).
 */
export function freshTarget(
  pending: PendingFocus,
  root: PublicClientNode,
  present: (nodeId: string) => boolean,
): string | undefined {
  const fresh = (node: PublicClientNode): string | undefined => {
    if (node.kind !== "group") return undefined;
    if (!pending.groups.includes(node.nodeId)) return controlIds(node).find(present);
    for (const child of node.children) {
      const found = fresh(child);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return fresh(root);
}
