import { createElement } from "react";
import type { DestinationsSource } from "../../runtime/destinations.ts";
import type { Feature } from "../feature.ts";
import { createDestinations } from "./model.ts";
import { DestinationsManager, DestinationsSheet } from "./view.tsx";

export const DESTINATIONS_OPEN = "destinations.open";

/**
 * Network destinations: the host-owned endpoints plugins may reach, listed, created, edited and
 * deleted. In the Destinations tab of Settings (slot `settings.section.destinations`) and in the
 * palette behind `destinations.open`. The runtime keeps them and refuses an invalid one.
 */
export function destinationsFeature(deps: { readonly source: DestinationsSource }): Feature {
  return {
    id: "destinations",
    install({ slots, actions, config }) {
      const destinations = createDestinations(deps.source, () => config.get().destinations);
      const section = slots.register({
        slot: "settings.section.destinations",
        owner: "destinations",
        op: { kind: "add" },
        render: (() => createElement(DestinationsManager, { destinations })) as never,
      });
      const sheet = slots.register({
        slot: "palette",
        owner: "destinations",
        op: { kind: "add" },
        render: (() => createElement(DestinationsSheet, { destinations })) as never,
      });
      const undo = actions.provide({
        id: DESTINATIONS_OPEN,
        title: "Network destinations",
        run: () => destinations.open(),
      });
      return () => {
        undo();
        destinations.close();
        for (const result of [section, sheet]) if (result.ok) result.registration.dispose();
      };
    },
  };
}
