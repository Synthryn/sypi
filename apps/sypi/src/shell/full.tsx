import { useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { useRenderContext } from "sytui";
import { regionsFor } from "./regions.ts";
import { cappedClass, panelRows, sidebarClass, transcriptClass } from "./shell-classes.ts";
import { Slot, useSlots } from "../slots/slot.tsx";
import type { SlotRegistry } from "../slots/registry.ts";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { GemMark } from "./gem-mark.tsx";
import { regionRef, type TourRegion } from "../features/tour/regions.ts";

function Header({ app }: { readonly app: AppStore }): ReactElement {
  const { theme, config } = useEnvironment();
  const runtime = useStore(app, (state) => state.runtime);
  const chips = [
    config.header.showSession ? runtime?.profile : undefined,
    config.header.showModel ? runtime?.model : undefined,
  ].filter((text): text is string => text !== undefined && text !== "");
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
      <div className="flex-1" />
      {chips.map((text) => (
        <span
          key={text}
          className={`bg-raised text-subtle px-1 ${theme.radius.control} ${theme.typography.chrome}`}
        >
          {text}
        </span>
      ))}
    </div>
  );
}

/** The shell's own surface: the header. Features declare the rest. */
export function declareShellDefaults(slots: SlotRegistry, app: AppStore): void {
  slots.declare("header", () => <Header app={app} />);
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

function Sidebar({
  id,
  width,
  region,
}: {
  id: string;
  width: number;
  region: TourRegion;
}): ReactElement | null {
  const drawn = useDrawn(id);
  if (!drawn) return null;
  return (
    <div ref={regionRef(region)} className={sidebarClass(width)}>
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
  scroll = true,
  region,
  children,
}: {
  min: number;
  max: number;
  scroll?: boolean;
  region?: TourRegion;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      {...(region === undefined ? {} : { ref: regionRef(region) })}
      className={cappedClass(min, max, scroll)}
    >
      {children}
    </div>
  );
}

/**
 * Both compositions share one tree so a slot's own state survives switching live: Minimal leaves
 * out the header and sidebars (and the todo stack), Full draws everything the width allows. Zen
 * mode takes the chrome away and holds the conversation and composer to a readable width.
 */
export function Shell({ app }: { readonly app: AppStore }): ReactElement {
  const { theme, config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const { layout } = config;
  const zen = useStore(app, (state) => state.zen === true);
  const show = regionsFor(layout, columns, rows, zen);
  const todos =
    layout.composition === "full" &&
    show.dock &&
    !show.todosInSidebar &&
    (!zen || config.zen.todos);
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
  const split = { ...panes, visible: !zen && !covered };
  return (
    <div className={`flex flex-col h-full w-full bg-canvas text-ink ${theme.typography.body}`}>
      {!zen && <Slot id="tabs" />}
      {show.header && <Slot id="header" />}
      <div className={`flex flex-row flex-1 min-h-0 ${covered && !beside ? "hidden" : ""}`}>
        {show.left && !covered && (
          <Sidebar id="sidebar.left" width={layout.leftSidebarWidth} region="sidebarLeft" />
        )}
        <div className={`flex flex-col flex-1 min-w-0 items-center ${covered ? "hidden" : ""}`}>
          <div
            className="flex flex-col flex-1 min-h-0 w-full"
            style={zen ? { maxWidth: `${config.zen.width}ch` } : {}}
          >
            <div
              ref={regionRef("transcript")}
              className={transcriptClass(layout.minTranscriptRows)}
            >
              <Slot id="transcript" />
            </div>
            {todos && (
              <Capped min={1} max={layout.todoMaxRows}>
                <Slot id="todos" />
              </Capped>
            )}
            {show.dock && (!zen || config.zen.todos) && <Slot id="intent" />}
            <Slot id="stop" />
            <Slot id="session.dock" />
            <Capped min={1} max={panelRows(config.pluginViews, rows)}>
              <Slot id="plugin.views" />
            </Capped>
            <Capped min={config.ask.minRows} max={config.ask.maxRows} scroll={false}>
              <Slot id="ask" />
            </Capped>
            <Capped
              min={layout.dockMinRows}
              max={layout.dockMaxRows}
              scroll={false}
              region="approvals"
            >
              <Slot id="approval" />
            </Capped>
            <div ref={regionRef("composer")} className="flex flex-col">
              <Slot id="composer" />
            </div>
          </div>
        </div>
        <Slot id="split" props={split} />
        {beside && <Slot id="panes" props={panes} />}
        {show.right && !covered && (
          <Sidebar id="sidebar.right" width={layout.rightSidebarWidth} region="sidebarRight" />
        )}
      </div>
      {!beside && <Slot id="panes" props={panes} />}
      {(!zen || config.zen.statusline) && (
        <div ref={regionRef("statusline")} className="flex flex-col">
          <Slot id="statusline" />
        </div>
      )}
      <Slot id="palette" />
      <Slot id="toasts" />
    </div>
  );
}
