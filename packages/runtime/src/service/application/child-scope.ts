import type { ChildWorkSnapshot } from "../../../../protocol/src/child-work-contract.ts";
import type { RuntimeContext } from "./context.ts";

interface SessionRef {
  readonly identity: { readonly sessionId: string };
}
/** The part of a subagent's record that places it in a tree of sessions. */
export interface ChildLink {
  readonly child: SessionRef;
  readonly parent: SessionRef;
}

/**
 * Whether walking a subagent's parents up to the root reaches `shown`, the session a window
 * shows, the way agents.children finds a tree. A loop in the records ends the walk unmatched.
 */
export function childUnder(shown: string, links: Iterable<ChildLink>, link: ChildLink): boolean {
  const all = [...links];
  const visited = new Set<string>();
  for (let up: ChildLink | undefined = link; up !== undefined;) {
    const parent: string = up.parent.identity.sessionId;
    if (parent === shown) return true;
    if (visited.has(parent)) return false;
    visited.add(parent);
    up = all.find((candidate) => candidate.child.identity.sessionId === parent);
  }
  return false;
}

/** Whether the window on `connectionId` may see or act on this subagent. */
export function childInWindow(
  ctx: RuntimeContext,
  connectionId: string,
  snapshot: ChildWorkSnapshot,
): boolean {
  const shown = (ctx.windows.get(connectionId)?.session ?? ctx.seed).identity.sessionId;
  return childUnder(shown, ctx.childSnapshots.values(), snapshot);
}

/** The subagent with this run ID, if the window may act on it; another window's reads as unknown. */
export function windowChild(
  ctx: RuntimeContext,
  connectionId: string,
  childRunId: string,
): ChildWorkSnapshot | undefined {
  const snapshot = ctx.childSnapshots.get(childRunId);
  return snapshot !== undefined && childInWindow(ctx, connectionId, snapshot)
    ? snapshot
    : undefined;
}
