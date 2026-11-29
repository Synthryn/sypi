import { createElement } from "react";
import type { Settings } from "../../config/settings.ts";
import type { Feature } from "../feature.ts";
import { lazyFeature } from "../lazy.ts";
import { tourFeature } from "./index.tsx";
import { TOUR_RUN } from "./model.ts";
import { TipLine } from "./tip.tsx";

/**
 * The tour as the client installs it: the tip on the welcome card and the cue to open the tour once
 * the first-run flow ends are there from the start; the tour itself (model, overlay, action) installs
 * the first time it opens, from `/tour` or from that cue.
 */
export function lazyTour(deps: { readonly settings: Settings; readonly auto: boolean }): Feature {
  const seed = Math.random();
  return lazyFeature({
    id: "tour",
    actions: ({ config }) => [
      { id: TOUR_RUN, title: config.get().tour.text["runTitle"] ?? "Guided tour", slash: ["tour"] },
    ],
    build: () => tourFeature({ ...deps, seed }),
    early({ slots, actions, config }, install) {
      slots.declare("empty.tip", () => createElement(TipLine, { actions, now: Date.now, seed }));
      let onboarded = config.get().onboarding.done;
      const stop = config.subscribe(() => {
        const current = config.get();
        const justFinished = !onboarded && current.onboarding.done;
        onboarded = current.onboarding.done;
        if (justFinished && deps.auto && current.tour.auto && !current.tour.done) {
          stop(); // the installed tour listens from here on
          install();
          void actions.run(TOUR_RUN);
        }
      });
      return stop;
    },
  });
}
