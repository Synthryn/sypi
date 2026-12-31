import { Column } from "../ui/column.tsx";
import { useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { regionsFor } from "./regions.ts";
import {
  cappedClass,
  conversationRows,
  panelRows,
  sidebarClass,
  transcriptClass,
} from "./shell-classes.ts";
import { Slot, useSlots, useUiMode } from "../slots/slot.tsx";
import type { SlotRegistry } from "../slots/registry.ts";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { Header } from "./header.tsx";
import { HeaderRegion } from "./header-region.tsx";
import { regionProps, useRegionFocus, useFocusAfterResize } from "./region-focus.ts";
import { panesBeside } from "./responsive.ts";
import { RightRail } from "./right-rail.tsx";
import { SessionSidebar } from "./session-sidebar.tsx";
import { useShellClient } from "./shell-client.ts";
import { Drawer, useDockMark, useDrawn, useWindowWidth } from "./sidebars.tsx";
import { placement } from "../features/statusline/placement.ts";
import { MoreBelow, useMoreBelow } from "../ui/more-below.tsx";
import { TOUCH_EXTRA_ROWS, useMetrics } from "../ui/metrics.ts";
import { py } from "../ui/space.ts";
import { regionRef, type TourRegion } from "../features/tour/regions.ts";
import { conversationOpacity, stageLayout, useStaged } from "./stage.ts";
import { shellKeys } from "./shell-keys.ts";
import { freeRows, useMainArea } from "./main-area.ts";
import { CARD_AND_TALL_ROWS, LowControls, waitingCardRows } from "../ui/card-rows.ts";
import { WaitingCards } from "./waiting-cards.tsx";
import { useArrival } from "./arrival.ts";

/** The shell's own surface: the header. Features declare the rest. */
export function declareShellDefaults(slots: SlotRegistry, app: AppStore): void {
  slots.declare("header", () => <Header app={app} />, "full");
}

function SidebarSlot({
  id,
  width,
  side,
  region,
}: {
  readonly id: string;
  readonly width: number;
  readonly side: "left" | "right";
  readonly region: TourRegion;
}): ReactElement | null {
  const drawn = useDrawn(id);
  const more = useMoreBelow();
  if (!drawn) return null;
  return (
    <div {...regionProps(region)} className={sidebarClass(width, side)}>
      <div {...more.track} className="flex flex-col flex-1 min-h-0 overflow-y-auto">
        <Slot id={id} />
      </div>
      <MoreBelow below={more.below} scroller={more.scroller} />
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
  children,
}: {
  min: number;
  max: number;
  scroll?: boolean;
  children: ReactNode;
}): ReactElement {
  return <div className={cappedClass(min, max, scroll)}>{children}</div>;
}

/** Whether a full-screen page (Settings, the library...) stands in for the conversation; `owner` asks for that page only. */
function usePageOpen(owner?: string): boolean {
  const slots = useSlots();
  const mode = useUiMode();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("transcript"),
  );
  return slots
    .resolve("transcript", mode)
    .some((item) => item.kind === "replace" && (owner === undefined || item.owner === owner));
}

/**
 * The Full presentation draws everything the width allows. Focus mode takes the chrome away and
 * holds the conversation and composer to a readable width.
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
  useFocusAfterResize(config.composer.autoFocus, columns, rows, actions);
  const waiting = useStore(waitingCardRows, (taken) => taken > 0);
  const free = useStore(freeRows, (row) => Math.min(rows, row ?? rows));
  const { page, touch } = useMetrics();
  const low = waiting && rows < CARD_AND_TALL_ROWS;
  const spare = free - (touch && !low ? TOUCH_EXTRA_ROWS : 0);
  const keptRows = conversationRows(spare, layout.minTranscriptRows, waiting);
  const focus = useStore(app, (state) => state.focus === true);
  const prefs = useStore(app, (state) => state.sidebars);
  const hasClient = useShellClient(app) !== undefined;
  useWindowWidth(columns);
  const show = regionsFor(layout, columns, rows, focus, prefs, config.ui.mode === "zen");
  useDockMark(app, show.right);
  const todos =
    show.dock &&
    !show.todosInSidebar &&
    // A drawer of the sidebar already lists them.
    !(show.drawer !== undefined && layout.todosInSidebar) &&
    (!focus || config.focus.todos);
  // A full screen pane covers the conversation, which stays mounted (hidden) so its state survives.
  const covered = useStore(app, (state) => state.paneFullscreen === true);
  const main = useMainArea(covered);
  const beside = panesBeside(config, columns);
  const leftDrawn = useDrawn("sidebar.left");
  const rightDrawn = useDrawn("sidebar.right");
  const bannerDrawn = useDrawn("chat.banner");
  const takenOver = useDrawn("takeover");
  // Settings brings its own category nav, and the session library its own list, in place of the session sidebar.
  const ownNav = usePageOpen("settings");
  const libraryOpen = usePageOpen("library");
  const leftVisible = show.left && !covered && !ownNav && !libraryOpen && (leftDrawn || hasClient);
  const rightVisible = show.right && !covered && (rightDrawn || prefs?.right === true);
  const panes = {
    reservedColumns:
      (leftVisible ? layout.leftSidebarWidth : 0) + (rightVisible ? layout.rightSidebarWidth : 0),
  };
  const split = { ...panes, visible: !focus && !covered };
  // The landing of an empty conversation: the composer sits above `below` rows instead of at the bottom.
  const stage = useStaged(app);
  // A panel open above the composer needs the rows the artwork and the suggestions under the composer would keep.
  const crowded = useStore(app, (state) => state.panelOpen === true);
  const panelFocused = useStore(app, (state) => state.panelFocused === true);
  const panelHome = useStore(app, (state) => state.panelHome === true);
  // The composer's width is its card's; the page padding either side of the card comes on top.
  const staged =
    stage === undefined
      ? undefined
      : stageLayout(stage, columns, rows, show.left || rows <= layout.condenseRows);
  const place = placement(config.statusline, columns);
  const pageOpen = usePageOpen();
  // A narrow window gives a page the header's rows: the page's own title row has its close button.
  const paged = pageOpen && columns < config.responsive.narrowColumns;
  const arrival = useArrival(app, "full");
  const bar = (!focus || config.focus.statusline) && (
    <div
      ref={regionRef("statusline")}
      className={`flex flex-col shrink-0 w-full border-hair ${place === "bottom" ? "pixel:border-t" : place === "top" ? "pixel:border-b" : ""}`}
    >
      <LowControls value={low}>
        {place === "side" ? (
          <Slot id="statusline" />
        ) : (
          <Slot id="statusline" props={{ column: !pageOpen && !covered }} />
        )}
      </LowControls>
    </div>
  );
  // A flow that owns the whole window (first-run setup) draws alone, with only the overlays above it.
  if (takenOver)
    return (
      <div
        className={`relative flex flex-col h-full w-full bg-canvas text-ink ${theme.typography.body}`}
        style={{ glyphProfile: config.appearance.ascii ? "ascii" : "unicode" }}
      >
        <Slot id="takeover" />
        <Slot id="palette" />
        <Slot id="toasts" />
      </div>
    );
  return (
    <div
      {...shellKeys(actions, crowded && !covered)}
      className={`relative flex flex-col h-full w-full bg-canvas text-ink ${theme.typography.body}`}
      // ASCII mode lowers every engine glyph below, borders included, through the glyph profile.
      style={{ ...arrival, glyphProfile: config.appearance.ascii ? "ascii" : "unicode" }}
    >
      {show.header && !paged && (
        <HeaderRegion>
          <LowControls value={low}>
            <Slot id="header" />
          </LowControls>
        </HeaderRegion>
      )}
      {place === "top" && covered && bar}
      <div className={`flex flex-row flex-1 min-h-0 ${covered && !beside ? "hidden" : ""}`}>
        {leftVisible &&
          (hasClient ? (
            <div
              {...regionProps("sidebarLeft")}
              className={sidebarClass(layout.leftSidebarWidth, "left")}
            >
              <SessionSidebar app={app} hasPanels={leftDrawn} />
            </div>
          ) : (
            <SidebarSlot
              id="sidebar.left"
              width={layout.leftSidebarWidth}
              side="left"
              region="sidebarLeft"
            />
          ))}
        <div
          {...main}
          className={`flex flex-col flex-1 min-w-0 overflow-hidden items-center ${covered ? "hidden" : ""}`}
        >
          <div
            className="flex flex-col flex-1 min-h-0 w-full"
            style={focus ? { maxWidth: `${config.focus.width}ch` } : {}}
          >
            {place === "top" && !covered && bar}
            {show.drawer !== undefined && <Drawer side={show.drawer} app={app} />}
            {bannerDrawn && show.drawer === undefined && (
              <div data-testid="chat-banner-slot" className="flex flex-col shrink-0">
                <Slot id="chat.banner" />
              </div>
            )}
            <div
              {...regionProps("transcript")}
              className={`${transcriptClass(keptRows)} relative ${show.drawer === "right" ? "hidden" : ""}`}
              {...(staged === undefined
                ? {}
                : {
                    style: {
                      minHeight: `${Math.max(keptRows, rows >= layout.condenseRows && !crowded ? (stage?.artRows ?? 0) : 0)}rem`,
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
              {staged !== undefined && !crowded && (
                // The art is only drawn: it must not catch the clicks meant for the messages it fades off.
                <div
                  className={`absolute inset-0 flex flex-col justify-end items-center pointer-events-none ${py(1)}`}
                >
                  <Slot id="hero" props={{ opacity: staged.artOpacity }} />
                </div>
              )}
            </div>
            {todos && (
              <Column className="min-h-0 shrink-[100]">
                <Capped min={1} max={layout.todoMaxRows}>
                  <Slot id="todos" />
                </Capped>
              </Column>
            )}
            <Slot id="stop" />
            <Column className="min-h-0 shrink-[100]">
              <Slot id="session.pills" />
              <Slot id="session.dock" />
            </Column>
            <div
              className={`flex flex-col shrink-[100] min-h-0 w-full ${staged === undefined ? "" : "self-center"}`}
              {...(staged === undefined
                ? {}
                : { style: { maxWidth: `${staged.composerWidth + 2 * page}ch` } })}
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
            <LowControls value={low}>
              <WaitingCards />
            </LowControls>
            {show.dock && (!focus || config.focus.todos) && <Slot id="intent" />}
            <div
              {...regionProps("composer")}
              className={`flex flex-col shrink-0 ${staged === undefined ? "" : "self-center w-full"}`}
              {...(staged === undefined
                ? {}
                : { style: { maxWidth: `${staged.composerWidth + 2 * page}ch` } })}
            >
              <LowControls value={low}>
                <Slot id="composer" />
              </LowControls>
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
            {place === "bottom" && !covered && bar}
          </div>
        </div>
        <Slot id="split" props={split} />
        {beside && <Slot id="panes" props={panes} />}
        {rightVisible && (
          <div
            {...regionProps("sidebarRight")}
            className={sidebarClass(layout.rightSidebarWidth, "right")}
          >
            <RightRail app={app} />
          </div>
        )}
        {place === "side" && bar}
      </div>
      {!beside && <Slot id="panes" props={panes} />}
      {place === "bottom" && covered && bar}
      <Slot id="palette" />
      <Slot id="toasts" />
      <Slot id="launch" />
    </div>
  );
}
