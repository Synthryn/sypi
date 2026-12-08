import type { ReactElement, ReactNode } from "react";
import { useRenderContext } from "sytui";
import { regionsFor } from "./regions.ts";
import { cappedClass, panelRows, sidebarClass, transcriptClass } from "./shell-classes.ts";
import { Slot } from "../slots/slot.tsx";
import type { SlotRegistry } from "../slots/registry.ts";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { Header } from "./header.tsx";
import { HeaderRegion } from "./header-region.tsx";
import { regionProps, useRegionFocus } from "./region-focus.ts";
import { panesBeside } from "./responsive.ts";
import { Drawer, useDrawn, useWindowWidth } from "./sidebars.tsx";
import { placement } from "../features/statusline/placement.ts";
import { PLUGIN_PANEL_CLOSE } from "../features/plugin-views/commands.ts";
import { MoreBelow, useMoreBelow } from "../ui/more-below.tsx";
import { regionRef, type TourRegion } from "../features/tour/regions.ts";
import { conversationOpacity, stageLayout, useStaged } from "./stage.ts";
import { typeAhead, type TypeAheadKey } from "../ui/type-ahead.ts";

/** The shell's own surface: the header. Features declare the rest. */
export function declareShellDefaults(slots: SlotRegistry, app: AppStore): void {
  slots.declare("header", () => <Header app={app} />);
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
  const more = useMoreBelow();
  if (!drawn) return null;
  return (
    <div {...regionProps(region)} className={sidebarClass(width)}>
      <div {...more.track} className="flex flex-col flex-1 min-h-0 overflow-y-auto">
        <Slot id={id} />
      </div>
      {more.below && <MoreBelow scroller={more.scroller} />}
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
  keep = false,
  region,
  children,
}: {
  min: number;
  max: number;
  scroll?: boolean;
  /** Never gives rows back: the panels around it yield first. */
  keep?: boolean;
  region?: TourRegion;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      {...(region === undefined ? {} : { ref: regionRef(region) })}
      className={cappedClass(min, max, scroll, keep)}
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
  const { theme, config, graphics, actions } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const { layout } = config;
  useRegionFocus(() => {
    if (actions.get("composer.focus") === undefined) return false;
    void actions.run("composer.focus");
    return true;
  });
  const zen = useStore(app, (state) => state.zen === true);
  const prefs = useStore(app, (state) => state.sidebars);
  useWindowWidth(columns);
  const show = regionsFor(layout, columns, rows, zen, prefs);
  const todos =
    layout.composition === "full" &&
    show.dock &&
    !show.todosInSidebar &&
    // A drawer of the sidebar already lists them.
    !(show.drawer !== undefined && layout.todosInSidebar) &&
    (!zen || config.zen.todos);
  // A full screen pane covers the conversation, which stays mounted (hidden) so its state survives.
  const covered = useStore(app, (state) => state.paneFullscreen === true);
  const beside = panesBeside(config, columns);
  const leftDrawn = useDrawn("sidebar.left");
  const rightDrawn = useDrawn("sidebar.right");
  const panes = {
    reservedColumns:
      (show.left && leftDrawn ? layout.leftSidebarWidth : 0) +
      (show.right && rightDrawn ? layout.rightSidebarWidth : 0),
  };
  const split = { ...panes, visible: !zen && !covered };
  // The landing of an empty conversation: the composer sits above `below` rows instead of at the bottom.
  const stage = useStaged(app);
  // A panel open above the composer needs the rows the artwork and the suggestions under the composer would keep.
  const crowded = useStore(app, (state) => state.panelOpen === true);
  const panelFocused = useStore(app, (state) => state.panelFocused === true);
  const panelHome = useStore(app, (state) => state.panelHome === true);
  const staged = stage === undefined ? undefined : stageLayout(stage, columns, rows);
  const place = placement(config.statusline, columns);
  const bar = (!zen || config.zen.statusline) && (
    <div ref={regionRef("statusline")} className="flex flex-col shrink-0">
      <Slot id="statusline" />
    </div>
  );
  return (
    <div
      // A sheet that has no focus yet takes the keys typed right after the key that opened it (the host runs capture handlers; the JSX types omit them).
      {...{ onKeyDownCapture: (event: TypeAheadKey) => void typeAhead.take(event) }}
      // Escape that no control, menu or the composer took still closes the newest plugin panel, wherever the focus is.
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.modifiers.length !== 0 || event.defaultPrevented)
          return;
        if (crowded && !covered && actions.get(PLUGIN_PANEL_CLOSE) !== undefined) {
          event.preventDefault();
          void (async () => {
            await actions.run(PLUGIN_PANEL_CLOSE);
            // A dock card (an ask or permission) can stand in for the composer, which then has no focus action.
            if (actions.get("composer.focus") !== undefined) await actions.run("composer.focus");
          })();
        }
      }}

      className={`relative flex flex-col h-full w-full bg-canvas text-ink ${theme.typography.body}`}
    >
      {show.header && (
        <HeaderRegion>
          <Slot id="header" />
        </HeaderRegion>
      )}
      {place === "top" && bar}
      <div className={`flex flex-row flex-1 min-h-0 ${covered && !beside ? "hidden" : ""}`}>
        {show.left && !covered && (
          <Sidebar id="sidebar.left" width={layout.leftSidebarWidth} region="sidebarLeft" />
        )}
        <div className={`flex flex-col flex-1 min-w-0 items-center ${covered ? "hidden" : ""}`}>
          <div
            className="flex flex-col flex-1 min-h-0 w-full"
            style={zen ? { maxWidth: `${config.zen.width}ch` } : {}}
          >
            {show.drawer !== undefined && <Drawer side={show.drawer} />}
            <div
              {...regionProps("transcript")}
              className={`${transcriptClass(layout.minTranscriptRows)} relative ${show.drawer === undefined ? "" : "hidden"}`}
              {...(staged === undefined
                ? {}
                : {
                    style: {
                      minHeight: `${Math.max(layout.minTranscriptRows, rows >= layout.condenseRows && !crowded ? (stage?.artRows ?? 0) : 0)}rem`,
                    },
                  })}
            >
              <div
                className="flex flex-col flex-1 min-h-0"
                {...(staged === undefined
                  ? {}
                  : {
                      style: {
                        opacity: conversationOpacity(staged.conversationOpacity, graphics),
                      },
                    })}
              >
                <Slot id="transcript" />
              </div>
              {staged !== undefined &&
                !crowded && (
                  // The art is only drawn: it must not catch the clicks meant for the messages it fades off.
                  <div className="absolute inset-0 flex flex-col justify-center items-center pointer-events-none">
                    <Slot id="hero" props={{ opacity: staged.artOpacity }} />
                  </div>
                )}
            </div>
            {todos && (
              <Capped min={1} max={layout.todoMaxRows}>
                <Slot id="todos" />
              </Capped>
            )}
            {show.dock && (!zen || config.zen.todos) && <Slot id="intent" />}
            <Slot id="stop" />
            <Slot id="session.dock" />
            <div
              className={`flex flex-col shrink min-h-0 w-full ${staged === undefined ? "" : "self-center"}`}
              {...(staged === undefined
                ? {}
                : { style: { maxWidth: `${staged.composerWidth}ch` } })}
            >
              <Capped
                min={1}
                // The panel scrolls inside (and shows its more-below cue): an outer scroller would clip it without one.
                scroll={false}
                max={panelRows(
                  config.pluginViews,
                  rows,
                  columns < config.responsive.narrowColumns,
                  panelFocused,
                  panelHome,
                )}
              >
                <Slot id="plugin.views" />
              </Capped>
            </div>
            <Capped min={config.ask.minRows} max={config.ask.maxRows} scroll={false} keep>
              <Slot id="ask" />
            </Capped>
            <Capped
              min={layout.dockMinRows}
              max={layout.dockMaxRows}
              scroll={false}
              keep
              region="approvals"
            >
              <Slot id="approval" />
            </Capped>
            <div
              {...regionProps("composer")}
              className={`flex flex-col ${staged === undefined ? "" : "self-center w-full"}`}
              {...(staged === undefined
                ? {}
                : { style: { maxWidth: `${staged.composerWidth}ch` } })}
            >
              <Slot id="composer" />
            </div>
            {staged !== undefined && (
              <div
                className="flex flex-col shrink min-h-0 overflow-hidden"
                style={{ height: `${crowded ? 0 : staged.belowRows}rem` }}
              >
                {stage?.below === true && !crowded && (
                  <Slot id="hero.below" props={{ opacity: staged.artOpacity }} />
                )}
              </div>
            )}
          </div>
        </div>
        <Slot id="split" props={split} />
        {beside && <Slot id="panes" props={panes} />}
        {show.right && !covered && (
          <Sidebar id="sidebar.right" width={layout.rightSidebarWidth} region="sidebarRight" />
        )}
        {place === "side" && bar}
      </div>
      {!beside && <Slot id="panes" props={panes} />}
      {place === "bottom" && bar}
      <Slot id="palette" />
      <Slot id="toasts" />
      <Slot id="launch" />
      <Slot id="approval.sheet" />
    </div>
  );
}
