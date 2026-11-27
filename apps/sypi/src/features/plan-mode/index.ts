import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { Feature } from "../feature.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import { chipText, followUp, readPlanPanel, type PlanPanel } from "./model.ts";

const segment: SegmentRender = ({ app, config }) => chipText(app.planMode, config.planMode);

/**
 * The plan package's plan mode on screen: a status-line chip (`plan`) while it is on, and the
 * messages the agent gets when the person approves a plan, sends it back, or starts plan mode
 * with a task. The plan itself, with Approve / Revise / Cancel, is the package's own panel, drawn
 * by the plugin views; this feature reads that panel back and never decides anything for the person.
 */
export function planModeFeature(deps: { readonly views: PluginViews }): Feature {
  return {
    id: "plan-mode",
    install({ slots, app, actions, client, config }) {
      const read = (): PlanPanel | undefined => {
        const panel = readPlanPanel(deps.views.deliveries());
        // Another session's panel is not this session's: until the client shows that session, no panel.
        return panel?.session === client.get().activeSessionId ? panel : undefined;
      };
      let seen = read();
      let shownIn = client.get().activeSessionId;
      // A session's plan mode is only shown, never acted on, until its panels have had time to arrive.
      let quietUntil = Date.now() + config.get().planMode.settleMs;
      const mirror = (panel: PlanPanel | undefined): void =>
        app.set((state) => {
          const phase = panel === undefined || panel.phase === "off" ? undefined : panel.phase;
          return state.planMode === phase ? state : { ...state, planMode: phase };
        });
      const sync = (): void => {
        const panel = read();
        const active = client.get().activeSessionId;
        if (active !== shownIn) quietUntil = Date.now() + config.get().planMode.settleMs;
        const message =
          Date.now() < quietUntil ? undefined : followUp(seen, panel, config.get().planMode);
        shownIn = active;
        seen = panel;
        mirror(panel);
        if (message?.trim()) void actions.run("session.send", message);
      };
      mirror(seen);
      slots.declare("statusline.segment.plan", segment as never);
      const stops = [
        deps.views.subscribe(sync),
        client.subscribe(() => {
          if (client.get().activeSessionId !== shownIn) sync();
        }),
        config.subscribe(sync),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}
