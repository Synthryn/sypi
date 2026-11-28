import { createElement } from "react";
import type { Settings } from "../../config/settings.ts";
import type { Feature } from "../feature.ts";
import { createTour } from "./model.ts";
import { TipLine } from "./tip.tsx";
import { TourView } from "./view.tsx";

export const TOUR_RUN = "tour.run";

/**
 * The guided tour and the tip of the day. The tour opens by itself once, right after the first-run
 * flow ends (`tour.auto`), and again whenever `/tour` runs; finishing or skipping it is remembered
 * in `tour.done`. The tip is drawn on the empty conversation through the `empty.tip` slot.
 */
export function tourFeature(deps: {
  readonly settings: Settings;
  /** Offer the tour after onboarding; false for fixtures and scripted runs. */
  readonly auto: boolean;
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
        render: (() => createElement(TourView, { tour, app, actions })) as never,
      });
      const undo = actions.provide({
        id: TOUR_RUN,
        title: config.get().tour.text["runTitle"] ?? "Guided tour",
        slash: ["tour"],
        run: () => tour.open(),
      });
      // Onboarding finishing during this run is the cue: `onboarding.done` turns true.
      let onboarded = config.get().onboarding.done;
      const stop = config.subscribe(() => {
        const current = config.get();
        const justFinished = !onboarded && current.onboarding.done;
        onboarded = current.onboarding.done;
        if (justFinished && deps.auto && current.tour.auto && !current.tour.done) tour.open();
      });
      return () => {
        stop();
        undo();
        if (overlay.ok) overlay.registration.dispose();
        tour.state.set((s) => ({ ...s, open: false }));
      };
    },
  };
}
