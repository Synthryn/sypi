import { createElement } from "react";
import { launchPlayed } from "../../config/domains/ui.ts";
import type { Settings } from "../../config/settings.ts";
import { useStore } from "../../state/store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { Launch } from "./view.tsx";

function Intro({ running, stop }: { readonly running: Store<boolean>; readonly stop: () => void }) {
  const on = useStore(running, (value) => value);
  return on ? createElement(Launch, { done: stop }) : null;
}

/**
 * The first-open intro: the mark and the title fade and spring in over the app, then leave. It starts
 * once the first frame is drawn (it is a late feature), plays on the first launch only or on every
 * launch as `launch.mode` says, and never plays under reduced motion or while the first-run
 * onboarding is still to do. The first play is recorded in
 * `launch.played`.
 */
export function launchFeature(deps: { readonly settings: Settings }): Feature {
  return {
    id: "launch",
    install({ slots, config }) {
      const running = createStore(false);
      const stop = (): void => running.set(false);
      slots.declare("launch", () => createElement(Intro, { running, stop }));
      const { launch, progress, onboarding } = config.get();
      const due = launch.mode === "every" || (launch.mode === "first" && !launch.played);
      // The first-run welcome has its own animation; two at once keep the terminal's graphics
      // probe unanswered and the whole session falls back to cells. The mark counts as shown.
      const play = due && !progress.reduceMotion && onboarding.done;
      if (play) running.set(true);
      if (launch.mode === "first" && (play || (due && !onboarding.done))) {
        const { settings } = deps;
        if (!settings.set(launchPlayed, true, "global").ok)
          settings.set(launchPlayed, true, "live");
      }
      return stop;
    },
  };
}
