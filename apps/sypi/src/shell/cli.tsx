import { useSyncExternalStore, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { selectApprovalQueue } from "../features/approvals/model.ts";
import { selectMessageIds } from "../state/selectors.ts";
import { Slot, useSlots, useUiMode } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { regionRef } from "../features/tour/regions.ts";
import { cappedClass, panelRows } from "./shell-classes.ts";
import { regionProps, useRegionFocus } from "./region-focus.ts";
import { useDrawn } from "./sidebars.tsx";
import { shellKeys } from "./shell-keys.ts";
import { useClientSlice, useShellClient } from "./shell-client.ts";

/**
 * The Minimal presentation: a plain scrolling CLI session on the whole screen. The welcome (or the
 * conversation) starts at the top and runs the full width; the status line and the prompt follow
 * it, and an empty session leaves the rest of the screen blank under them. Settings, panes and
 * the palette take the screen over, as in the other presentations.
 */
export function CliShell({ app }: { readonly app: AppStore }): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  useRegionFocus(() => {
    if (actions.get("composer.focus") === undefined) return false;
    void actions.run("composer.focus");
    return true;
  });
  const client = useShellClient(app);
  const empty =
    useClientSlice(
      client,
      (s) => (s.activeSessionId === undefined ? 0 : selectMessageIds(s, s.activeSessionId).length),
      0,
    ) === 0;
  // A waiting approval follows the reply it asks about; the status line and prompt stay at the bottom.
  const approving = useClientSlice(
    client,
    (s) => selectApprovalQueue(s).current !== undefined,
    false,
  );
  const covered = useStore(app, (state) => state.paneFullscreen === true);
  const panelOpen = useStore(app, (state) => state.panelOpen === true);
  const panelFocused = useStore(app, (state) => state.panelFocused === true);
  const panelHome = useStore(app, (state) => state.panelHome === true);
  // A panel the keyboard is in fills the screen; asks and approvals still show, as they need an answer.
  const sheet = panelOpen && panelFocused && !covered;
  const takenOver = useDrawn("takeover");
  // A full-screen page (Settings...) stands in for the conversation and takes the status line with it.
  const slots = useSlots();
  const mode = useUiMode();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("transcript"),
  );
  const paged = slots.resolve("transcript", mode).some((item) => item.kind === "replace");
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
      style={{ glyphProfile: config.appearance.ascii ? "ascii" : "unicode" }}
    >
      <div className={`flex flex-col flex-1 min-h-0 ${covered ? "hidden" : ""}`}>
        <div className={sheet ? "hidden" : "flex flex-col min-h-0"}>
          <Slot id="toasts" />
        </div>
        <div
          {...regionProps("transcript")}
          className={
            sheet
              ? "hidden"
              : `flex flex-col min-h-0 ${(empty && !paged) || approving ? "" : "flex-1"}`
          }
        >
          {/* Unmounted while a sheet or pane covers it, so it is laid out afresh when it returns. */}
          {!sheet && !covered && <Slot id="transcript" />}
        </div>
        <div className={sheet ? "hidden" : cappedClass(1, config.layout.todoMaxRows, true, false)}>
          <Slot id="todos" />
        </div>
        <div className={sheet ? "hidden" : "flex flex-col"}>
          <Slot id="intent" />
          <Slot id="stop" />
          <Slot id="session.pills" />
          <Slot id="session.dock" />
        </div>
        <div
          className={
            sheet
              ? "flex flex-col flex-1 min-h-0"
              : cappedClass(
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
                )
          }
        >
          <Slot id="plugin.views" />
        </div>
        <div className={cappedClass(config.ask.minRows, config.ask.maxRows, false, true)}>
          <Slot id="ask" />
        </div>
        <div
          ref={regionRef("approvals")}
          className={cappedClass(config.layout.dockMinRows, config.layout.dockMaxRows, false, true)}
        >
          <Slot id="approval" />
        </div>
        {approving && <div className="flex-1" />}
        <div
          ref={regionRef("statusline")}
          className={sheet || paged ? "hidden" : "flex flex-col shrink-0"}
        >
          <Slot id="statusline" />
        </div>
        <div {...regionProps("composer")} className={sheet ? "hidden" : "flex flex-col shrink-0"}>
          <Slot id="composer" />
        </div>
      </div>
      <Slot id="panes" props={{ reservedColumns: 0 }} />
      <Slot id="palette" />
      <Slot id="launch" />
      <Slot id="approval.sheet" />
    </div>
  );
}
