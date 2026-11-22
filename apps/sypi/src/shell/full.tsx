import { useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { useRenderContext } from "sytui";
import { regionsFor } from "./regions.ts";
import { Slot, useSlots } from "../slots/slot.tsx";
import type { SlotRegistry } from "../slots/registry.ts";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { GemMark } from "./gem-mark.tsx";

function Header(): ReactElement {
  const { theme, config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const compact = columns < config.layout.compactHeaderColumns;
  const { gap } = theme.spacing[config.density];
  // One row, as tall as the gem: the transcript keeps the height.
  return (
    <div
      className={`flex flex-row items-center bg-surface ${compact ? "gap-1 px-1" : `${gap} px-2`}`}
    >
      <GemMark />
      <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
        {config.labels.title}
      </span>
    </div>
  );
}

/** The shell's own surface: the header. Features declare the rest. */
export function declareShellDefaults(slots: SlotRegistry): void {
  slots.declare("header", () => <Header />);
}

/** Whether anything draws in the slot right now. */
function useDrawn(id: string): boolean {
  const registry = useSlots();
  useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.generation(id),
  );
  return registry.resolve(id).length > 0;
}

function Sidebar({ id, width }: { id: string; width: number }): ReactElement | null {
  const drawn = useDrawn(id);
  if (!drawn) return null;
  return (
    <div
      className={`flex flex-col shrink-0 min-h-0 overflow-y-auto border-border bg-surface w-[${width}ch]`}
    >
      <Slot id={id} />
    </div>
  );
}

/**
 * A panel that grows to `max` rows and then scrolls. It gives rows back before the transcript
 * does, down to `min` while it has content (an empty panel takes no row).
 */
function Capped({
  min,
  max,
  children,
}: {
  min: number;
  max: number;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className={`flex flex-col shrink min-h-[${min}rem] empty:min-h-0 overflow-y-auto max-h-[${max}rem]`}
    >
      {children}
    </div>
  );
}

/**
 * Both compositions share one tree so a slot's own state survives switching live: Minimal leaves
 * out the header and sidebars (and the todo stack), Full draws everything the width allows.
 */
export function Shell({ app }: { readonly app: AppStore }): ReactElement {
  const { theme, config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const { layout } = config;
  const show = regionsFor(layout, columns, rows);
  const todos = layout.composition === "full" && show.dock && !show.todosInSidebar;
  // A full screen pane covers the conversation, which stays mounted (hidden) so its state survives.
  const covered = useStore(app, (state) => state.paneFullscreen === true);
  const beside = config.panes.placement === "right";
  const leftDrawn = useDrawn("sidebar.left");
  const rightDrawn = useDrawn("sidebar.right");
  const panes = {
    reservedColumns:
      (show.left && leftDrawn ? layout.leftSidebarWidth : 0) +
      (show.right && rightDrawn ? layout.rightSidebarWidth : 0),
  };
  return (
    <div className={`flex flex-col h-full w-full bg-canvas text-ink ${theme.typography.body}`}>
      {show.header && <Slot id="header" />}
      <div className={`flex flex-row flex-1 min-h-0 ${covered && !beside ? "hidden" : ""}`}>
        {show.left && !covered && <Sidebar id="sidebar.left" width={layout.leftSidebarWidth} />}
        <div className={`flex flex-col flex-1 min-w-0 ${covered ? "hidden" : ""}`}>
          <div className={`flex flex-col flex-1 min-h-[${layout.minTranscriptRows}rem]`}>
            <Slot id="transcript" />
          </div>
          {todos && (
            <Capped min={1} max={layout.todoMaxRows}>
              <Slot id="todos" />
            </Capped>
          )}
          {show.dock && <Slot id="intent" />}
          <Slot id="stop" />
          <Slot id="session.dock" />
          <Capped min={1} max={layout.dockMaxRows}>
            <Slot id="plugin.views" />
          </Capped>
          <Capped min={layout.dockMinRows} max={layout.dockMaxRows}>
            <Slot id="approval" />
          </Capped>
          <Slot id="composer" />
        </div>
        {beside && <Slot id="panes" props={panes} />}
        {show.right && !covered && <Sidebar id="sidebar.right" width={layout.rightSidebarWidth} />}
      </div>
      {!beside && <Slot id="panes" props={panes} />}
      <Slot id="statusline" />
      <Slot id="palette" />
    </div>
  );
}
