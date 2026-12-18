import { createElement, lazy, Suspense } from "react";
import { Slot } from "../../slots/slot.tsx";
import type { Feature } from "../feature.ts";
import { runStage, type StageDeps } from "./stage.ts";

/** The artwork and what it needs are read when the landing first draws, not at start. */
const HeroArt = lazy(async () => ({ default: (await import("./view.tsx")).HeroArt }));

/**
 * The landing of an empty conversation: artwork above a centred composer that glides to the bottom,
 * with the conversation fading in above it, when the first message is sent. The motion is kept in
 * `app.stage` (see `stage.ts`) and drawn by the shell; this feature supplies its two surfaces, the
 * artwork (`hero`) and what sits under the composer (`hero.below`, the `home` surface).
 */
export function heroFeature(deps: Pick<StageDeps, "now" | "frame"> = {}): Feature {
  return {
    id: "hero",
    install({ slots, client, app, actions, config }) {
      slots.declare(
        "hero",
        (props: { opacity: number; cells?: boolean; fit?: boolean; top?: boolean }) =>
          createElement(
            Suspense,
            { fallback: null },
            createElement(HeroArt, {
              opacity: props.opacity,
              cells: props.cells === true,
              fit: props.fit === true,
              top: props.top === true,
            }),
          ),
      );
      slots.declare("hero.below", () =>
        createElement(Slot, {
          id: "home",
          props: { client, app, actions, landing: true },
        }),
      );
      return runStage({ client, app, config, ...deps });
    },
  };
}

export const hero: Feature = heroFeature();
