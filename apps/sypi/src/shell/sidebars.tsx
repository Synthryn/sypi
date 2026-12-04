import { useEffect, useSyncExternalStore, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import { regionProps } from "./region-focus.ts";
import type { Feature } from "../features/feature.ts";
import { Slot, useSlots } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { IconButton } from "../ui/button.tsx";
import { MoreBelow, useMoreBelow } from "../ui/more-below.tsx";
import { useShortcut } from "../ui/shortcut.ts";
import { regionsFor } from "./regions.ts";

export type Side = "left" | "right";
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
  install({ app, config, actions, slots }) {
    const flip = (side: Side) => (): void => {
      const { layout } = config.get();
      const min = side === "left" ? layout.leftSidebarMinColumns : layout.rightSidebarMinColumns;
      const fits = seen.columns >= min;
      const drawn = slots.resolve(`sidebar.${side}`).length > 0;
      const asked = app.get().sidebars ?? {};
      // With nothing in it the sidebar is closed whatever the width says: the key then asks for it,
      // and the file tree (left) or the outline (right) answer by filling it.
      const next = !(drawn && (asked[side] ?? fits));
      // Matching what the width does on its own is no preference at all.
      const other = side === "left" ? "right" : "left";
      app.set((state) => ({
        ...state,
        sidebars: {
          ...(next && !fits ? {} : { [other]: asked[other] }),
          [side]: next === (drawn && fits) ? undefined : next,
        },
      }));
    };
    const undo = (["left", "right"] as const).map((side) =>
      actions.provide({
        id: SIDEBAR_TOGGLE[side],
        title: side === "left" ? "Toggle left sidebar" : "Toggle right sidebar",
        run: flip(side),
      }),
    );
    return () => {
      for (const stop of undo) stop();
    };
  },
};

/** The header's way to the sidebars while the width has no room for them beside the conversation. */
export function PanelsButton({
  app,
  size,
}: {
  readonly app: AppStore;
  readonly size?: "regular" | "compact";
}): ReactElement | null {
  const { config, actions } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const keys = {
    left: useShortcut(SIDEBAR_TOGGLE.left),
    right: useShortcut(SIDEBAR_TOGGLE.right),
  };
  const prefs = useStore(app, (state) => state.sidebars);
  const rightDrawn = useDrawn("sidebar.right");
  const leftDrawn = useDrawn("sidebar.left");
  const show = regionsFor(config.layout, columns, rows, false, prefs);
  const side: Side | undefined =
    rightDrawn && !show.right ? "right" : leftDrawn && !show.left ? "left" : undefined;
  if (!config.responsive.panelsButton || side === undefined) return null;
  return (
    <IconButton
      icon="panels"
      {...(size === undefined ? {} : { size })}
      tabStop={false}
      variant={show.drawer === undefined ? "quiet" : "secondary"}
      label={config.responsive.panelsLabel}
      shortcut={keys[side]}
      onPress={() => void actions.run(SIDEBAR_TOGGLE[side])}
    />
  );
}

/** A sidebar drawn over the conversation, with its own way out. */
export function Drawer({ side }: { readonly side: Side }): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const words = config.responsive;
  const more = useMoreBelow();
  return (
    <div
      {...regionProps(side === "left" ? "sidebarLeft" : "sidebarRight")}
      className="flex flex-col flex-1 min-h-0 w-full bg-surface"
    >
      <div className="flex flex-row items-center px-2">
        <span className={`flex-1 ${theme.typography.strong} text-ink`}>{words.panelsLabel}</span>
        <IconButton
          icon="close"
          variant="quiet"
          label={words.closeLabel}
          onPress={() => void actions.run(SIDEBAR_TOGGLE[side])}
        />
      </div>
      <div {...more.track} className="flex flex-col flex-1 min-h-0 overflow-y-auto">
        <Slot id={`sidebar.${side}`} />
      </div>
      {more.below && <MoreBelow scroller={more.scroller} />}
    </div>
  );
}
