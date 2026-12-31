import { createElement } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { contextViewerFeature } from "../context-viewer/index.tsx";
import type { Feature } from "../feature.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import { createSessionCommands, SESSION_ACTIONS, type SessionActionId } from "./model.ts";
import { SessionDock } from "./view.tsx";
import { fill } from "../../text/template.ts";
import { contextGaugeTone } from "../../ui/chat.tsx";

/** Context usage worded by how sure it is; an empty label hides that case. */
const usage: SegmentRender = ({ app: appState, config: settings }) => {
  const context = appState.context;
  if (!settings.session.contextShow || context === undefined) return null;
  const { contextLabel, contextEstimatedLabel, contextUnavailableLabel } = settings.session;
  const label =
    context.percent === null
      ? contextUnavailableLabel
      : context.certainty === "known"
        ? contextLabel
        : contextEstimatedLabel;
  if (label === "") return null;
  const tone = context.percent === null ? "muted" : contextGaugeTone(context.percent);
  return {
    text: fill(label, { percent: context.percent ?? "" }),
    tone: tone === "muted" ? "neutral" : tone,
  };
};

/** Actions that are buttons of the dock, not things to search the palette for. */
const BUTTONS: ReadonlySet<SessionActionId> = new Set([
  SESSION_ACTIONS.cdConfirm,
  SESSION_ACTIONS.cdCancel,
  SESSION_ACTIONS.clearConfirm,
  SESSION_ACTIONS.clearCancel,
  SESSION_ACTIONS.compactCancel,
  SESSION_ACTIONS.compactAllow,
  SESSION_ACTIONS.compactDecline,
  SESSION_ACTIONS.sideStop,
  SESSION_ACTIONS.sideDismiss,
  SESSION_ACTIONS.sideSteer,
]);

/** Titles of the actions defaults.ts does not declare (`/cd`, `/clear`, `/compact` and `/side` it does). */
const TITLES: Readonly<Partial<Record<SessionActionId, string>>> = {
  [SESSION_ACTIONS.cdConfirm]: "Confirm moving the session",
  [SESSION_ACTIONS.cdCancel]: "Cancel moving the session",
  [SESSION_ACTIONS.clearConfirm]: "Confirm clearing the context",
  [SESSION_ACTIONS.clearCancel]: "Keep the context",
  [SESSION_ACTIONS.compactCancel]: "Cancel queued compaction",
  [SESSION_ACTIONS.compactAllow]: "Allow compaction",
  [SESSION_ACTIONS.compactDecline]: "Decline compaction",
  [SESSION_ACTIONS.sideStop]: "Stop side question",
  [SESSION_ACTIONS.sideSteer]: "Steer the running turn with the side answer",
  [SESSION_ACTIONS.sideDismiss]: "Dismiss side panel",
};

/**
 * `/cd`, `/compact` and `/side`, the context usage in the status line, and the dock that shows
 * their state. Like run-control it needs the runtime's control, so it is built per client and
 * installed beside `FEATURES`.
 */
export function sessionCommandsFeature(deps: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
}): Feature {
  return {
    id: "session-commands",
    install: (context) => {
      const { slots, actions, app, config } = context;
      // `/context` is the other half of `/clear`: one feature, one runtime control.
      const viewer = contextViewerFeature(deps).install(context);
      const commands = createSessionCommands({ ...deps, app, config });
      slots.declare("session.dock", () => createElement(SessionDock, { commands, actions }));
      slots.declare("statusline.segment.context", usage);
      const undo = (Object.values(SESSION_ACTIONS) as SessionActionId[]).map((id) =>
        actions.provide({
          id,
          run: commands.handlers[id],
          ...(TITLES[id] === undefined ? {} : { title: TITLES[id] }),
          ...(BUTTONS.has(id) ? { palette: false } : {}),
        }),
      );
      const stop = commands.watch();
      return () => {
        viewer();
        stop();
        for (const step of undo.toReversed()) step();
      };
    },
  };
}
