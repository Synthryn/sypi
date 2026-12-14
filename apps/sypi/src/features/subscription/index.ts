import { createElement } from "react";
import type { ResetsSource } from "../../runtime/resets.ts";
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
import { followWall } from "./wall.ts";

const segment: SegmentRender = ({ app, now, config }) =>
  segmentText(app.subscription ?? [], now, config.subscription);

/**
 * Pause and auto-resume of a subscription account whose usage window is used up. The runtime does
 * the waiting; this surface mirrors it: a `subscription` status segment with the countdown, a
 * banner above the composer, and actions to resume now or cancel the waiting requests. Like
 * approvals it is built per client because it needs the runtime's source.
 */
export function subscriptionFeature(deps: {
  readonly source: SubscriptionSource;
  /** Where saved resets are read from. The wall only reads them; it never spends one. */
  readonly resets?: () => ResetsSource | undefined;
  readonly credential?: (provider: string, accountId: string) => Promise<string | undefined>;
}): {
  readonly feature: Feature;
  readonly control: SubscriptionControl;
} {
  const control = createSubscriptionControl(deps.source);
  const feature: Feature = {
    id: "subscription",
    install: ({ slots, app, actions, client, config }) => {
      const mirror = () =>
        app.set((state) =>
          state.subscription === deps.source.pauses.get()
            ? state
            : { ...state, subscription: deps.source.pauses.get() },
        );
      mirror();
      const stopMirroring = deps.source.pauses.subscribe(mirror);
      const stopWall = followWall({
        pauses: deps.source.pauses,
        resets: deps.resets ?? (() => undefined),
        credential: deps.credential ?? (() => Promise.resolve(undefined)),
        config: () => config.get().savedResets,
        client,
      });
      slots.declare("statusline.segment.subscription", segment);
      const banner = slots.register({
        slot: "stop",
        owner: "subscription",
        op: { kind: "add", placement: "before" },
        render: () => createElement(PauseBanner, { app, control }),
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
        stopWall();
      };
    },
  };
  return { feature, control };
}
