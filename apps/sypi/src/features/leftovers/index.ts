import { createElement } from "react";
import type { LeftoverSource } from "../../runtime/leftovers.ts";
import type { Feature } from "../feature.ts";
import { createLeftoverControl, LEFTOVER_ACTIONS, type LeftoverControl } from "./model.ts";
import { LeftoverCard } from "./view.tsx";

/**
 * Isolated child worktrees a crashed runtime left with unsettled changes: a card above the
 * composer with Apply or Discard for each, and slash actions that settle every one. Built per
 * client because it needs the runtime's source.
 */
export function leftoversFeature(deps: { readonly source: LeftoverSource }): {
  readonly feature: Feature;
  readonly control: LeftoverControl;
} {
  const control = createLeftoverControl(deps.source);
  const feature: Feature = {
    id: "leftovers",
    install: ({ slots, actions }) => {
      const card = slots.register({
        slot: "stop",
        owner: "leftovers",
        op: { kind: "add", placement: "before" },
        render: (() => createElement(LeftoverCard, { source: deps.source, control })) as never,
      });
      const undo = [
        actions.provide({
          id: LEFTOVER_ACTIONS.apply,
          title: "Apply interrupted isolated work",
          slash: ["apply-leftovers"],
          run: () => control.settle("apply"),
        }),
        actions.provide({
          id: LEFTOVER_ACTIONS.discard,
          title: "Discard interrupted isolated work",
          slash: ["discard-leftovers"],
          run: () => control.settle("discard"),
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        if (card.ok) card.registration.dispose();
      };
    },
  };
  return { feature, control };
}
