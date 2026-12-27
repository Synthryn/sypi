import type { DirectHandle } from "@synthryn/sytui";
import { createStore, type Store } from "../../state/create-store.ts";
import { createRegistry, type ContextMenuRegistry, type TargetRef } from "./registry.ts";

/** An element that can have a menu: what it stands for and how to find it on screen. */
export interface Candidate {
  ref: TargetRef;
  readonly element: { current: DirectHandle | null };
}

/** The menu being shown: its targets and the cell it opened at. */
interface OpenMenu {
  readonly targets: readonly TargetRef[];
  /** The element the popover is anchored to. */
  readonly trigger: DirectHandle;
  /** Where the pointer was (or the top of the element, for the key), in window cells. */
  readonly column: number;
  readonly row: number;
}

/**
 * The one menu of a client. The registry is where items (and later plugins) are added; views
 * (`useContextTarget`) report what is hovered or focused so the key knows where to open.
 */
export interface ContextMenus {
  /** Replaced by each install, so a second client in the same process starts without the first one's items. */
  registry: ContextMenuRegistry;
  readonly open: Store<OpenMenu | undefined>;
  /** How many installed features serve the menu; views draw no handlers while 0. */
  installed: number;
  readonly focused: Set<Candidate>;
  hovered: Candidate | undefined;
  /** Opens at the pointer cell on `trigger`. */
  openAt(candidate: Candidate, trigger: DirectHandle, column: number, row: number): void;
  /** Opens on the element itself, without a pointer (a button, a key); false when it is not drawn. */
  openOn(candidate: Candidate): boolean;
  /** Opens on the innermost focused element, else the last hovered one; false when there is none. */
  openFocused(): boolean;
}

/** Among the elements that hold focus, the one nested deepest: its own expansion holds the others. */
function innermost(
  registry: ContextMenuRegistry,
  candidates: readonly Candidate[],
): Candidate | undefined {
  let best: { readonly candidate: Candidate; readonly covers: number } | undefined;
  for (const candidate of candidates) {
    const expanded = registry.expand(candidate.ref).map((t) => JSON.stringify(t));
    const covers = candidates.filter((other) =>
      expanded.includes(JSON.stringify(other.ref)),
    ).length;
    if (best === undefined || covers >= best.covers) best = { candidate, covers };
  }
  return best?.candidate;
}

function createContextMenus(): ContextMenus {
  const open = createStore<OpenMenu | undefined>(undefined);
  const menus: ContextMenus = {
    registry: createRegistry(),
    open,
    installed: 0,
    focused: new Set(),
    hovered: undefined,
    openAt(candidate, trigger, column, row) {
      open.set({ targets: menus.registry.expand(candidate.ref), trigger, column, row });
    },
    openOn(candidate) {
      const element = candidate.element.current;
      const rect = element?.getRect();
      if (!element || !rect) return false;
      menus.openAt(candidate, element, rect.column + 1, Math.max(rect.row, 0));
      return true;
    },
    openFocused() {
      const candidate = innermost(menus.registry, [...menus.focused]) ?? menus.hovered;
      return candidate !== undefined && menus.openOn(candidate);
    },
  };
  return menus;
}

/** The menu of this process's client, like the other client-wide registries. */
export const contextMenus: ContextMenus = createContextMenus();
