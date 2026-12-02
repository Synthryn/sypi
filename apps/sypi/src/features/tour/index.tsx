import { createElement } from "react";
import type { Settings } from "../../config/settings.ts";
import type { Feature } from "../feature.ts";
import { createTour, TOUR_RUN } from "./model.ts";
import { TipLine } from "./tip.tsx";
import { TourView } from "./view.tsx";

/**
 * The guided tour and the tip of the day. The tour opens only when `/tour` runs (the first-run flow
 * is the one onboarding); finishing or skipping it is remembered in `tour.done`. The tip is drawn on the empty conversation through the `empty.tip` slot.
 */
export function tourFeature(deps: {
  readonly settings: Settings;
  /** Test seams: the clock and the launch's tip seed. */
  readonly now?: () => number;
  readonly seed?: number;
}): Feature {
  return {
    id: "tour",
    install({ slots, actions, config, app }) {
      const tour = createTour({ settings: deps.settings, config: () => config.get() });
      const now = deps.now ?? Date.now;
      const seed = deps.seed ?? Math.random();
      slots.declare("empty.tip", () => createElement(TipLine, { actions, now, seed }));
      const overlay = slots.register({
        slot: "palette",
        owner: "tour",
        op: { kind: "add" },
        render: () => createElement(TourView, { tour, app, actions }),
      });
      const undo = actions.provide({
        id: TOUR_RUN,
        title: config.get().tour.text["runTitle"] ?? "Guided tour",
        slash: ["tour"],
        run: () => tour.open(),
      });
      return () => {
        undo();
        if (overlay.ok) overlay.registration.dispose();
        tour.state.set((s) => ({ ...s, open: false }));
      };
    },
  };
}
