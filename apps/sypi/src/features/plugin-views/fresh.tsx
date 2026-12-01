import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import type { DirectHandle } from "sytui";
import { onFrame } from "../../state/frame.ts";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import type { PublicView } from "../../../../../packages/protocol/src/public-session-methods.ts";

/**
 * Brings a card a package just added into view, so a button that stages one (a request to approve,
 * a reply) visibly does something even when the card lands above the part of the panel on screen.
 * It acts only while the keyboard or pointer is inside the panel, never for a background update.
 */
export const RevealNew = createContext<(target: DirectHandle) => boolean>(() => true);

/** Frames a card waits to be drawn before it is given up on. */
const DRAW_FRAMES = 6;

/** The nodeId of the group a view already on screen newly shows, first in reading order. */
export const FreshGroup = createContext<string | undefined>(undefined);

export function idsOf(node: PublicClientNode, into = new Set<string>()): Set<string> {
  into.add(node.nodeId);
  if (node.kind === "group") for (const child of node.children) idsOf(child, into);
  return into;
}

/** What each view on screen showed last, by `package/view`; a view drawn again compares itself with it. */
const shownBefore = new WeakMap<object, Map<string, ReadonlySet<string>>>();

export function seenBefore(owner: object, view: string): ReadonlySet<string> | undefined {
  return shownBefore.get(owner)?.get(view);
}

export function remember(owner: object, view: string, root: PublicClientNode): void {
  const views = shownBefore.get(owner) ?? new Map<string, ReadonlySet<string>>();
  views.set(view, idsOf(root));
  shownBefore.set(owner, views);
}

/** Marks the group a view on screen shows now that its last draw did not: the card that appeared. */
export function FreshView({
  owner,
  view,
  children,
}: {
  readonly owner: object;
  readonly view: PublicView;
  readonly children: ReactNode;
}): ReactElement {
  const key = `${view.scope.pluginId}/${view.scope.viewId}`;
  const fresh = firstNewGroup(view.root, seenBefore(owner, key));
  useEffect(() => remember(owner, key, view.root), [owner, key, view.root]);
  return <FreshGroup.Provider value={fresh}>{children}</FreshGroup.Provider>;
}

/** The first group in `node` that is not in `seen` and whose parent is: the card that appeared. */
export function firstNewGroup(
  node: PublicClientNode,
  seen: ReadonlySet<string> | undefined,
): string | undefined {
  if (node.kind !== "group" || seen === undefined) return undefined;
  for (const child of node.children) {
    if (child.kind === "group" && !seen.has(child.nodeId)) return child.nodeId;
    const deeper = firstNewGroup(child, seen);
    if (deeper !== undefined) return deeper;
  }
  return undefined;
}

/** A group's frame that reveals itself when it is the card that just appeared. */
export function Revealed({
  nodeId,
  className,
  children,
}: {
  readonly nodeId: string;
  readonly className: string;
  readonly children: ReactNode;
}): ReactElement {
  const fresh = useContext(FreshGroup) === nodeId;
  const reveal = useContext(RevealNew);
  const box = useRef<DirectHandle>(null);
  // The attempts outlive the render that marked the card fresh (the next republish clears the mark), so only unmounting stops them.
  const cancel = useRef((): void => undefined);
  useEffect(() => () => cancel.current(), []);
  useEffect(() => {
    if (!fresh) return;
    cancel.current();
    // The card has no place on screen until the frame that draws it: it is revealed once it has.
    let frames = 0;
    const attempt = (): void => {
      if (box.current !== null && !reveal(box.current) && ++frames < DRAW_FRAMES) {
        cancel.current = onFrame(attempt);
      }
    };
    cancel.current = onFrame(attempt);
  }, [fresh, reveal]);
  return (
    <div ref={box} className={className}>
      {children}
    </div>
  );
}
