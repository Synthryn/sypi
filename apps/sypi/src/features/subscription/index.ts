import { createElement } from "react";
import { credentialOf, type ResetsSource } from "../../runtime/resets.ts";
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
import { followAutoResets } from "../usage/auto-resets.ts";
import { subscriptionAccounts } from "../usage/resets-model.ts";
import type { ModelsSource } from "../../runtime/models.ts";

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
  /** The signed-in accounts: names the credential a pause belongs to and lists the ones checked for expiring resets. */
  readonly models?: Pick<ModelsSource, "providers">;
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
      const credential = (provider: string, accountId: string) =>
        deps.models === undefined
          ? Promise.resolve(undefined)
          : credentialOf(deps.models, provider, accountId);
      const stopWall = followWall({
        pauses: deps.source.pauses,
        resets: deps.resets ?? (() => undefined),
        credential,
        config: () => config.get().savedResets,
        client,
      });
      const auto = followAutoResets({
        pauses: deps.source.pauses,
        resets: deps.resets ?? (() => undefined),
        accounts: () => subscriptionAccounts(deps.models),
        credential,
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
          slash: ["resume-waiting", "resume-subscription"],
          run: control.resume,
        }),
        actions.provide({
          id: SUBSCRIPTION_ACTIONS.cancel,
          title: "Cancel paused subscription requests",
          slash: ["stop-waiting", "cancel-subscription"],
          run: control.cancel,
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        if (banner.ok) banner.registration.dispose();
        stopMirroring();
        stopWall();
        auto.stop();
      };
    },
  };
  return { feature, control };
}
