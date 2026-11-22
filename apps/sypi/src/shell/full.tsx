import { useSyncExternalStore, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { SypiConfig } from "../config/schema.ts";
import { Slot, useSlots } from "../slots/slot.tsx";
import type { SlotRegistry } from "../slots/registry.ts";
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
    <div className={`flex flex-col shrink-0 border-border bg-surface w-[${width}ch]`}>
      <Slot id={id} />
    </div>
  );
}

export interface Regions {
  readonly header: boolean;
  readonly left: boolean;
  readonly right: boolean;
  /** Todo stack and intent line. */
  readonly dock: boolean;
}

/** Which regions the composition shows at this terminal size. */
export function regionsFor(layout: SypiConfig["layout"], columns: number, rows: number): Regions {
  const full = layout.composition === "full";
  return {
    header: full,
    left: full && columns >= layout.leftSidebarMinColumns,
    right: full && columns >= layout.rightSidebarMinColumns,
    dock: rows >= layout.condenseRows,
  };
}

/**
 * Both compositions share one tree so a slot's own state survives switching live: Minimal leaves
 * out the header and sidebars (and the todo stack), Full draws everything the width allows.
 */
export function Shell(): ReactElement {
  const { theme, config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const { layout } = config;
  const show = regionsFor(layout, columns, rows);
  const todos = layout.composition === "full" && show.dock;
  return (
    <div className={`flex flex-col h-full w-full bg-canvas text-ink ${theme.typography.body}`}>
      {show.header && <Slot id="header" />}
      <div className="flex flex-row flex-1 min-h-0">
        {show.left && <Sidebar id="sidebar.left" width={layout.leftSidebarWidth} />}
        <div className="flex flex-col flex-1 min-w-0">
          <Slot id="transcript" />
          {todos && <Slot id="todos" />}
          {show.dock && <Slot id="intent" />}
          <Slot id="stop" />
          <Slot id="session.dock" />
          <Slot id="approval" />
          <Slot id="composer" />
        </div>
        {show.right && <Sidebar id="sidebar.right" width={layout.rightSidebarWidth} />}
      </div>
      <Slot id="statusline" />
      <Slot id="palette" />
    </div>
  );
}
