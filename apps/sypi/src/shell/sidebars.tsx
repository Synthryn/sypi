import { useEffect, useSyncExternalStore, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { regionProps } from "./region-focus.ts";
import { keyBindings } from "../actions/defaults.ts";
import { matchesChord } from "../features/composer/model.ts";
import type { Feature } from "../features/feature.ts";
import { useSlots } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { IconButton, Sheet } from "../ui/index.ts";
import { regionsFor } from "./regions.ts";
import { RightRail } from "./right-rail.tsx";
import { SessionSidebar } from "./session-sidebar.tsx";
import { bindShellClient, getShellClient, useShellClient } from "./shell-client.ts";

export type Side = "left" | "right";
type DrawerKey = Parameters<typeof matchesChord>[0] & {
  preventDefault(): void;
  stopPropagation(): void;
};
export const SIDEBAR_TOGGLE: Readonly<Record<Side, string>> = {
  left: "sidebar.left.toggle",
  right: "sidebar.right.toggle",
};

/** The window as the shell last drew it: the toggles are run by keys and buttons, outside any render. */
const seen = { columns: Number.POSITIVE_INFINITY };

/** Records the width the shell draws at, for the toggle to tell whether a sidebar fits beside the conversation. */
export function useWindowWidth(columns: number): void {
  useEffect(() => {
    seen.columns = columns;
  }, [columns]);
}

/**
 * Marks the right panel as docked whenever it is drawn beside the conversation, however it got
 * there: narrowing the window then leaves the conversation, not a drawer over it.
 */
export function useDockMark(app: AppStore, docked: boolean): void {
  useEffect(() => {
    if (!docked) return;
    app.set((state) =>
      state.sidebars?.rightDocked === true
        ? state
        : { ...state, sidebars: { ...state.sidebars, rightDocked: true } },
    );
  }, [app, docked]);
}

/** Whether anything draws in the slot right now. */
export function useDrawn(id: string): boolean {
  const registry = useSlots();
  useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.generation(id),
  );
  return registry.resolve(id).length > 0;
}

/**
 * Shows or hides a sidebar. Where the width has room it sits beside the conversation and the key
 * hides it; where it has none the same key opens it as a drawer over the conversation.
 */
export const sidebarsFeature: Feature = {
  id: "sidebars",
  install({ app, client, config, actions, slots }) {
    const unbindClient = bindShellClient(app, client);
    const flip = (side: Side) => (): void => {
      if (config.get().ui.mode === "zen") return;
      const { layout } = config.get();
      const min = side === "left" ? layout.leftSidebarMinColumns : layout.rightSidebarMinColumns;
      const fits = seen.columns >= min;
      const hasSlot = slots.resolve(`sidebar.${side}`).length > 0;
      // The left sidebar always hosts SessionSidebar once sidebarsFeature is installed.
      const defaultShown = side === "left" && (hasSlot || getShellClient(app) !== undefined);
      const asked = app.get().sidebars ?? {};
      // A panel docked in a wider window is not on screen now: the key opens it, as a drawer.
      const hidden = side === "right" && !fits && asked.rightDocked === true;
      const currentlyOpen =
        asked[side] === true ? !hidden : asked[side] === false ? false : defaultShown && fits;
      const next = !currentlyOpen;
      // Matching what the width does on its own is no preference at all.
      const other = side === "left" ? "right" : "left";
      app.set((state) => ({
        ...state,
        sidebars: {
          ...(next && !fits ? {} : { [other]: asked[other] }),
          ...(side === "right"
            ? { rightDocked: next && fits }
            : next && !fits
              ? {}
              : { rightDocked: asked.rightDocked }),
          [side]: next === (defaultShown && fits) ? undefined : next,
        },
      }));
    };
    const undo = (["left", "right"] as const).map((side) =>
      actions.provide({
        id: SIDEBAR_TOGGLE[side],
        run: flip(side),
      }),
    );
    return () => {
      for (const stop of undo) stop();
      unbindClient();
    };
  },
};

/**
 * Persistent right-panel toggle in the header: highlights when the right rail is open (docked or
 * drawer) and toggles `sidebar.right.toggle` (`Ctrl+Alt+B`). Falls back to `sidebar.left.toggle`
 * only when the left slot is contributed without a right rail or session sidebar.
 */
export function PanelsButton({ app }: { readonly app: AppStore }): ReactElement | null {
  const { config, actions } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const prefs = useStore(app, (state) => state.sidebars);
  const rightDrawn = useDrawn("sidebar.right");
  const leftDrawn = useDrawn("sidebar.left");
  const hasClient = useShellClient(app) !== undefined;
  const show = regionsFor(config.layout, columns, rows, false, prefs, config.ui.mode === "zen");

  if (!config.responsive.panelsButton || config.ui.mode === "zen") return null;
  if (!rightDrawn && !leftDrawn && !hasClient) return null;

  const side: Side = rightDrawn || hasClient ? "right" : !show.left ? "left" : "right";
  const isOpen =
    side === "right"
      ? (show.right && (rightDrawn || prefs?.right === true)) || show.drawer === "right"
      : show.left || show.drawer === "left";

  return (
    <IconButton
      icon="panels"
      variant={isOpen ? "secondary" : "quiet"}
      className={isOpen ? "bg-selected text-ink" : ""}
      testId="header-panels-toggle"
      label={config.responsive.panelsLabel}
      onPress={() => void actions.run(SIDEBAR_TOGGLE[side])}
    />
  );
}

/**
 * A sidebar drawn over the conversation when the terminal is too narrow (or collapsed).
 * Left uses a slide-over `Sheet` over `bg-scrim`; right opens the tabbed `RightRail` drawer.
 */
export function Drawer({
  side,
  app,
}: {
  readonly side: Side;
  readonly app: AppStore;
}): ReactElement {
  const { config, actions } = useEnvironment();
  const leftDrawn = useDrawn("sidebar.left");
  const close = (): void => {
    void actions.run(SIDEBAR_TOGGLE[side]);
  };
  // The keymap's chords stop at a modal sheet, so the drawer reads the one that opened it itself;
  // taking it also keeps a text field in the drawer from reading it as a caret move.
  const closeKeys =
    keyBindings(config).find((binding) => binding.id === SIDEBAR_TOGGLE[side])?.keys ?? [];
  const closeOnKey = (event: DrawerKey): void => {
    if (!closeKeys.some((chord) => matchesChord(event, chord))) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };

  if (side === "left") {
    return (
      <Sheet
        isOpen
        side="left"
        width={config.layout.leftSidebarWidth}
        onClose={close}
        testId="sidebar-left-drawer"
        flush
        className="bg-surface border-r-0"
      >
        <div
          {...regionProps("sidebarLeft")}
          className="flex flex-col flex-1 min-h-0 w-full"
          onKeyDown={closeOnKey}
        >
          <SessionSidebar app={app} onClose={close} hasPanels={leftDrawn} />
        </div>
      </Sheet>
    );
  }

  return (
    <div
      {...regionProps("sidebarRight")}
      data-testid="sidebar-right-drawer"
      className="flex flex-col flex-1 min-h-0 w-full bg-surface"
    >
      <RightRail app={app} onClose={close} />
    </div>
  );
}
