import { createElement } from "react";
import type { ActionResult } from "../../actions/registry.ts";
import type { SubagentSource, SubagentView } from "../../runtime/subagents.ts";
import type { Feature } from "../feature.ts";
import type { AddressControl } from "../../runtime/address-types.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import {
  AGENT_ACTIONS,
  createSubagents,
  findAgent,
  nextExpiry,
  segmentText,
  visibleAgents,
  type Subagents,
} from "./model.ts";
import type { Registration } from "../../slots/registry.ts";
import { createNative } from "../multiplexers/native.ts";
import { batches, liveAgents } from "./live.ts";
import { steerPrompt } from "./hub.ts";
import { AgentList } from "./list.tsx";
import { AgentTray, AgentViewer } from "./view.tsx";

/**
 * The session's child agents: a tray in the right sidebar and a status segment (`agents`) listing
 * them, and a live view of one in the dock above the composer, with Stop for that child alone.
 * Like approvals it is built per client because the source comes from the runtime attachment.
 */
export function subagentsFeature(deps: {
  readonly source: SubagentSource;
  /** Where the inbox count is read; the runtime connection may come and go, so it is read per call. */
  readonly addresses?: Pick<AddressControl, "readAddress">;
}): {
  readonly feature: Feature;
  readonly subagents: Subagents;
} {
  const { addresses } = deps;
  const subagents = createSubagents(
    deps.source,
    addresses === undefined
      ? undefined
      : async (address) =>
          (await addresses.readAddress?.(address)) ?? {
            ok: false,
            reason: "no runtime is connected",
          },
  );
  const segment: SegmentRender = ({ config, now }) =>
    segmentText(deps.source.agents.get(), now, config.subagents);
  const feature: Feature = {
    id: "subagents",
    install: ({ slots, app, actions, config }) => {
      // Steering asks the main agent, which holds the authority to write to an agent, to pass it on;
      // with subagents.directSteer it goes to the agent itself, as the person's own message.
      const steer = (
        agent: SubagentView,
        message: string,
      ): ActionResult | Promise<ActionResult> => {
        const hub = config.get().subagents.hub;
        return hub.directSteer
          ? actions.run(AGENT_ACTIONS.steer, `${agent.id} ${message}`)
          : actions.run("session.send", steerPrompt(hub, agent, message));
      };
      const props = { source: deps.source, subagents, steer };
      const native = createNative({
        config,
        source: deps.source,
        cwd: () => app.get().runtime?.workspace ?? process.cwd(),
      });
      // The tray takes sidebar room only while it has agents to list, so an idle sidebar stays closed.
      let tray: Registration | undefined;
      const offerTray = (): void => {
        const want =
          visibleAgents(deps.source.agents.get(), Date.now(), config.get().subagents).length > 0;
        if (want && tray?.active !== true) {
          const result = slots.register({
            slot: "sidebar.right",
            owner: "subagents",
            op: { kind: "add" },
            render: () => createElement(AgentTray, props),
          });
          tray = result.ok ? result.registration : undefined;
        } else if (!want) {
          tray?.dispose();
          tray = undefined;
        }
      };
      offerTray();
      const viewer = slots.register({
        slot: "session.dock",
        owner: "subagents",
        op: { kind: "add", placement: "before" },
        render: () => createElement(AgentViewer, props),
      });
      const picker = slots.register({
        slot: "palette",
        owner: "subagents",
        op: { kind: "add" },
        render: () => createElement(AgentList, props),
      });
      slots.declare("statusline.segment.agents", segment);
      // The status line redraws on app changes, so a changed agent list nudges it.
      const nudge = () => app.set((state) => ({ ...state }));
      const stopMirroring = deps.source.agents.subscribe(nudge);
      // Task cards in the transcript show the live children from this mirror.
      liveAgents.set(deps.source.agents.get());
      const stopLive = deps.source.agents.subscribe(() => liveAgents.set(deps.source.agents.get()));
      // A finished agent leaves the tray and segment on its own clock: redraw when the next is due.
      let expiry: ReturnType<typeof setTimeout> | undefined;
      const rearm = () => {
        clearTimeout(expiry);
        const due = nextExpiry(deps.source.agents.get(), Date.now(), config.get().subagents);
        if (due === undefined) return;
        // A fresh list redraws the tray and (through the mirror) the status line.
        expiry = setTimeout(() => deps.source.agents.set((list) => [...list]), due);
      };
      const stopRearming = [
        deps.source.agents.subscribe(rearm),
        config.subscribe(rearm),
        deps.source.agents.subscribe(offerTray),
        config.subscribe(offerTray),
      ];
      rearm();
      const stopWatching = subagents.watch();
      const undo = [
        actions.provide({
          id: AGENT_ACTIONS.open,
          run(ref) {
            // Alone it is the picker (empty when there are none), unless there is only one agent to look at.
            if (ref === undefined && deps.source.agents.get().length !== 1)
              return subagents.showList();
            const agent = findAgent(deps.source.agents.get(), ref);
            if (agent === undefined) return subagents.open(ref);
            return native.open("agents", agent.id, agent.name, () => subagents.open(ref));
          },
        }),
        actions.provide({
          id: AGENT_ACTIONS.close,
          run: () => subagents.close(),
        }),
        actions.provide({
          id: AGENT_ACTIONS.steer,
          run: (argument = "") => {
            const split = argument.search(/\s/);
            return split < 0
              ? { ok: false, reason: "subagents.steer needs an agent and a message" }
              : deps.source.steer(argument.slice(0, split), argument.slice(split + 1));
          },
        }),
        actions.provide({
          id: AGENT_ACTIONS.stop,
          run: (ref) => subagents.stop(ref),
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        native.dispose();
        stopWatching();
        stopMirroring();
        stopLive();
        liveAgents.set([]);
        batches.clear();
        for (const stop of stopRearming) stop();
        clearTimeout(expiry);
        if (viewer.ok) viewer.registration.dispose();
        if (picker.ok) picker.registration.dispose();
        tray?.dispose();
      };
    },
  };
  return { feature, subagents };
}
