import type { Settings } from "../config/settings.ts";
import type { RuntimeControl } from "../runtime/control.ts";
import { sidebarsFeature } from "../shell/sidebars.tsx";
import { composerFeature } from "./composer/index.ts";
import type { Feature, FeatureContext } from "./feature.ts";
import { hero } from "./hero/index.ts";
import { homeFeature } from "./home/index.tsx";
import { intent } from "./intent/index.tsx";
import { launchFeature } from "./launch/index.tsx";
import { statusline } from "./statusline/index.tsx";
import { todos } from "./todos/index.tsx";
import { toolCards } from "./tool-cards/index.tsx";
import { lazyTour } from "./tour/lazy.ts";
import { transcriptFeature } from "./transcript/index.ts";

/**
 * Built-in features of the first screen, installed in order. Each lives in `features/<id>/`; the
 * rest (`deferred.ts`) installs once the screen is drawn.
 */
export const FIRST_SCREEN: readonly Feature[] = [
  transcriptFeature,
  statusline,
  intent,
  todos,
  composerFeature,
  hero,
  toolCards,
  sidebarsFeature,
];

/**
 * The parts of the first screen built per client: the home dashboard, the welcome card's tip, the
 * launch intro. Installed later, they would change a screen the person already reads.
 */
export const welcomeFeatures = (deps: {
  readonly settings: Settings;
  readonly home: string;
  readonly control: RuntimeControl;
}): Feature[] => [
  homeFeature({ control: deps.control, home: deps.home }),
  lazyTour({ settings: deps.settings }),
  launchFeature({ settings: deps.settings }),
];

/** Installs every feature given; the result uninstalls them in reverse order. */
export function installFeatures(
  context: FeatureContext,
  features: readonly Feature[] = FIRST_SCREEN,
): () => void {
  const undo = features.map((feature) => feature.install(context));
  return () => {
    for (const step of undo.toReversed()) step();
  };
}
