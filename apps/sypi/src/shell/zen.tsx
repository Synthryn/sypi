import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { cappedClass, panelRows } from "./shell-classes.ts";
import { Slot } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { regionProps, useRegionFocus } from "./region-focus.ts";
import { regionRef } from "../features/tour/regions.ts";
import { shellKeys } from "./shell-keys.ts";
import { useArrival } from "./arrival.ts";
import { useDrawn } from "./sidebars.tsx";
import { asciiSafe } from "../features/tool-cards/card.tsx";
import { useZenLanding, ZenLanding } from "./zen-landing.tsx";

/**
 * The Zen presentation: the conversation, the cards that stand in for the composer, the
 * composer and one status line, one cell in from each edge. No header, sidebars, split or art;
 * panes, the palette and sheets open over the whole screen.
 */
export function ZenShell({ app }: { readonly app: AppStore }): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  useRegionFocus(() => {
    if (actions.get("composer.focus") === undefined) return false;
    void actions.run("composer.focus");
    return true;
  });
  const covered = useStore(app, (state) => state.paneFullscreen === true);
  const panelOpen = useStore(app, (state) => state.panelOpen === true);
  const panelFocused = useStore(app, (state) => state.panelFocused === true);
  const panelHome = useStore(app, (state) => state.panelHome === true);
  // A panel the keyboard is in fills the screen; asks and approvals still show, as they need an answer.
  const sheet = panelOpen && panelFocused && !covered;
  // Only the footer fades: turns written into the scrollback keep the colours they were written in.
  const arrival = useArrival(app, "zen");
  const bannerDrawn = useDrawn("chat.banner");
  const takenOver = useDrawn("takeover");
  const composerDrawn = useDrawn("composer");
  // A page that hides the composer (Settings, Sessions...) keeps the whole window: the inline root otherwise fits its content.
  // The empty conversation fills the window with the artwork and a centred composer; a turn brings the footer back to its content's height.
  const landing = useZenLanding(app) && composerDrawn && !sheet && !covered;
  const status = (
    <div
      ref={regionRef("statusline")}
      className={sheet ? "hidden" : "flex flex-col shrink-0"}
      style={arrival}
    >
      <Slot id="statusline" />
    </div>
  );
  const composer = (
    <div
      {...regionProps("composer")}
      className={sheet ? "hidden" : "flex flex-col px-1"}
      style={arrival}
    >
      <Slot id="composer" />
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
        <Slot id="approval.sheet" />
      </div>
    );
  return (
    <div
      {...shellKeys(actions, panelOpen && !covered)}
      className={`relative flex flex-col h-full w-full bg-canvas text-ink ${theme.typography.body}`}
      style={{
        glyphProfile: config.appearance.ascii ? "ascii" : "unicode",
        ...(landing || !composerDrawn ? { height: `${rows}rem` } : {}),
      }}
    >
      <div className={`flex flex-col flex-1 min-h-0 ${covered ? "hidden" : ""}`}>
        <div
          className={
            sheet ? "hidden" : `flex flex-col px-1 ${landing ? "shrink-0" : "flex-1 min-h-0"}`
          }
        >
          {/* A click target only: a focusable gear would take the launch focus from the conversation and the panel (Ctrl+, opens settings by key). */}
          <span
            data-testid="zen-settings"
            className="absolute top-0 right-1 text-subtle"
            onPointerUp={() => void actions.run("settings.open")}
          >
            {asciiSafe(config.appearance.ascii, theme.icons.settings, "*")}
          </span>
          <Slot id="toasts" />
          {bannerDrawn && (
            <div data-testid="chat-banner-slot" className="flex flex-col shrink-0">
              <Slot id="chat.banner" />
            </div>
          )}
          <div {...regionProps("transcript")} className="flex flex-col flex-1 min-h-0">
            {/* Unmounted while a sheet or pane covers it, so it writes its turns afresh when it returns. */}
            {!sheet && !covered && <Slot id="transcript" />}
          </div>
          <div className={cappedClass(1, config.layout.todoMaxRows, true, false)}>
            <Slot id="todos" />
          </div>
          <Slot id="stop" />
          <Slot id="session.pills" />
          <Slot id="session.dock" />
        </div>
        <div
          className={
            sheet
              ? "flex flex-col flex-1 min-h-0 px-1"
              : `px-1 ${cappedClass(
                  1,
                  panelRows(
                    config.pluginViews,
                    rows,
                    columns < config.responsive.narrowColumns,
                    panelFocused,
                    panelHome,
                  ),
                  false,
                  false,
                )}`
          }
        >
          <Slot id="plugin.views" />
        </div>
        <div className={`px-1 ${cappedClass(1, config.ask.maxRows, false, true)}`}>
          <Slot id="ask" />
        </div>
        <div
          ref={regionRef("approvals")}
          className={`px-1 ${cappedClass(config.layout.dockMinRows, config.layout.dockMaxRows, false, true)}`}
        >
          <Slot id="approval" />
        </div>
        <Slot id="intent" />
        {landing ? <ZenLanding>{composer}</ZenLanding> : composer}
        {status}
      </div>
      <Slot id="panes" props={{ reservedColumns: 0 }} />
      <Slot id="palette" />
      <Slot id="launch" />
      <Slot id="approval.sheet" />
    </div>
  );
}
