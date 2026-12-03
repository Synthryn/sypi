import type { PluginViews } from "../../runtime/plugin-views.ts";
import { pluginProviders, providerOf } from "../../runtime/roles.ts";
import type { Feature } from "../feature.ts";
import { commandActionId } from "../plugin-views/commands.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import { chipText, followUp, readPlanPanel, type PlanPanel } from "./model.ts";

export const PLAN_TOGGLE = "plan.toggle";

const segment: SegmentRender = ({ app, config }) => chipText(app.planMode, config.planMode);

/**
 * The plan package's plan mode on screen: a status-line chip (`plan`) while it is on, and the
 * messages the agent gets when the person approves a plan, sends it back, or starts plan mode
 * with a task. The plan itself, with Approve / Revise / Cancel, is the package's own panel, drawn
 * by the plugin views; this feature reads that panel back and never decides anything for the person.
 * The package numbers every transition: the client acts once on each new number, and never on
 * those a session already held when it was opened.
 */
export function planModeFeature(deps: { readonly views: PluginViews }): Feature {
  return {
    id: "plan-mode",
    install({ slots, app, actions, client, config }) {
      /** The package's newest panel, whichever session it is for: what the opened session already held. */
      const newest = (): PlanPanel | undefined =>
        readPlanPanel(deps.views.deliveries(), providerOf("plan-view")?.package);
      const mirror = (panel: PlanPanel | undefined): void =>
        app.set((state) => {
          const phase = panel === undefined || panel.phase === "off" ? undefined : panel.phase;
          return state.planMode === phase ? state : { ...state, planMode: phase };
        });
      let epoch = deps.views.epoch();
      // What the client has already handled: the panel when its session opened, then each one acted on.
      let handled = newest();
      const sync = (): void => {
        const latest = newest();
        // Another session's panel is not this session's: until the client shows that session, no panel.
        const panel = latest?.session === client.get().activeSessionId ? latest : undefined;
        mirror(panel);
        if (deps.views.epoch() !== epoch) {
          // A session was opened: what it holds now happened before and is only shown.
          epoch = deps.views.epoch();
          handled = latest;
          return;
        }
        const before = handled?.session === panel?.session ? handled : undefined;
        if (panel === undefined || panel.transition <= (before?.transition ?? 0)) return;
        handled = panel;
        const message = followUp(before, panel, config.get().planMode);
        if (message?.trim()) void actions.run("session.send", message);
      };
      let shown = client.get().activeSessionId;
      mirror(handled?.session === client.get().activeSessionId ? handled : undefined);
      slots.declare("statusline.segment.plan", segment);
      // The key does what the package's own command does: `/plan` starts plan mode, `/plan off` leaves it.
      const undoToggle = actions.provide({
        id: PLAN_TOGGLE,
        title: "Toggle plan mode",
        run() {
          const command = actions.get(commandActionId("plan", "plan"));
          if (command === undefined)
            return { ok: false, reason: "The plan package is not installed." };
          return actions.run(command.id, app.get().planMode === undefined ? undefined : "off");
        },
      });
      const stops = [
        deps.views.subscribe(sync),
        pluginProviders.subscribe(sync),
        client.subscribe(() => {
          if (client.get().activeSessionId === shown) return;
          shown = client.get().activeSessionId;
          sync();
        }),
        config.subscribe(sync),
      ];
      return () => {
        undoToggle();
        for (const stop of stops) stop();
      };
    },
  };
}
