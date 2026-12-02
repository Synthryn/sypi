import { createElement } from "react";
import type { Settings } from "../../config/settings.ts";
import type { Feature } from "../feature.ts";
import { lazyFeature } from "../lazy.ts";
import { tourFeature } from "./index.tsx";
import { TOUR_RUN } from "./model.ts";
import { TipLine } from "./tip.tsx";

/**
 * The tour as the client installs it: the tip on the welcome card is there from the start; the tour
 * itself (model, overlay, action) installs the first time `/tour` runs.
 */
export function lazyTour(deps: { readonly settings: Settings }): Feature {
  const seed = Math.random();
  return lazyFeature({
    id: "tour",
    actions: ({ config }) => [
      { id: TOUR_RUN, title: config.get().tour.text["runTitle"] ?? "Guided tour", slash: ["tour"] },
    ],
    build: () => tourFeature({ ...deps, seed }),
    early({ slots, actions }) {
      slots.declare("empty.tip", () => createElement(TipLine, { actions, now: Date.now, seed }));
      return () => undefined;
    },
  });
}
