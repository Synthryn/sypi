import { createElement } from "react";
import type { SubagentSource } from "../../runtime/subagents.ts";
import type { Feature } from "../feature.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import { AGENT_ACTIONS, createSubagents, segmentText, type Subagents } from "./model.ts";
import { AgentTray, AgentViewer } from "./view.tsx";

/**
 * The session's child agents: a tray in the right sidebar and a status segment (`agents`) listing
 * them, and a live view of one in the dock above the composer, with Stop for that child alone.
 * Like approvals it is built per client because the source comes from the runtime attachment.
 */
export function subagentsFeature(deps: { readonly source: SubagentSource }): {
  readonly feature: Feature;
  readonly subagents: Subagents;
} {
  const subagents = createSubagents(deps.source);
  const segment: SegmentRender = ({ config, now }) =>
    segmentText(deps.source.agents.get(), now, config.subagents);
  const feature: Feature = {
    id: "subagents",
    install: ({ slots, app, actions }) => {
      const props = { source: deps.source, subagents };
      const tray = slots.register({
        slot: "sidebar.right",
        owner: "subagents",
        op: { kind: "add" },
        render: (() => createElement(AgentTray, props)) as never,
      });
      const viewer = slots.register({
        slot: "session.dock",
        owner: "subagents",
        op: { kind: "add", placement: "before" },
        render: (() => createElement(AgentViewer, props)) as never,
      });
      slots.declare("statusline.segment.agents", segment as never);
      // The status line redraws on app changes, so a changed agent list nudges it.
      const stopMirroring = deps.source.agents.subscribe(() => app.set((state) => ({ ...state })));
      const stopWatching = subagents.watch();
      const undo = [
        actions.provide({
          id: AGENT_ACTIONS.open,
          title: "Open an agent",
          slash: ["agents"],
          run: (ref) => subagents.open(ref),
        }),
        actions.provide({
          id: AGENT_ACTIONS.close,
          title: "Close the agent view",
          slash: ["close-agent"],
          run: () => subagents.close(),
        }),
        actions.provide({
          id: AGENT_ACTIONS.stop,
          title: "Stop an agent",
          slash: ["stop-agent"],
          run: (ref) => subagents.stop(ref),
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        stopWatching();
        stopMirroring();
        if (viewer.ok) viewer.registration.dispose();
        if (tray.ok) tray.registration.dispose();
      };
    },
  };
  return { feature, subagents };
}
