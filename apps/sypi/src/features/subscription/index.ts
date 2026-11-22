import { createElement } from "react";
import type { SubscriptionSource } from "../../runtime/subscription.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import type { Feature } from "../feature.ts";
import {
  createSubscriptionControl,
  segmentText,
  SUBSCRIPTION_ACTIONS,
  type SubscriptionControl,
} from "./model.ts";
import { PauseBanner } from "./view.tsx";

const segment: SegmentRender = ({ app, now, config }) =>
  segmentText(app.subscription ?? [], now, config.subscription);

/**
 * Pause and auto-resume of a subscription account whose usage window is used up. The runtime does
 * the waiting; this surface mirrors it: a `subscription` status segment with the countdown, a
 * banner above the composer, and actions to resume now or cancel the waiting requests. Like
 * approvals it is built per client because it needs the runtime's source.
 */
export function subscriptionFeature(deps: { readonly source: SubscriptionSource }): {
  readonly feature: Feature;
  readonly control: SubscriptionControl;
} {
  const control = createSubscriptionControl(deps.source);
  const feature: Feature = {
    id: "subscription",
    install: ({ slots, app, actions }) => {
      const mirror = () =>
        app.set((state) =>
          state.subscription === deps.source.pauses.get()
            ? state
            : { ...state, subscription: deps.source.pauses.get() },
        );
      mirror();
      const stopMirroring = deps.source.pauses.subscribe(mirror);
      slots.declare("statusline.segment.subscription", segment as never);
      const banner = slots.register({
        slot: "stop",
        owner: "subscription",
        op: { kind: "add", placement: "before" },
        render: (() => createElement(PauseBanner, { app, control })) as never,
      });
      const undo = [
        actions.provide({
          id: SUBSCRIPTION_ACTIONS.resume,
          title: "Resume paused subscription now",
          slash: ["resume-subscription"],
          run: control.resume,
        }),
        actions.provide({
          id: SUBSCRIPTION_ACTIONS.cancel,
          title: "Cancel paused subscription requests",
          slash: ["cancel-subscription"],
          run: control.cancel,
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        if (banner.ok) banner.registration.dispose();
        stopMirroring();
      };
    },
  };
  return { feature, control };
}
