import { composerFeature } from "./composer/index.ts";
import type { Feature, FeatureContext } from "./feature.ts";
import { hero } from "./hero/index.ts";
import { intent } from "./intent/index.tsx";
import { statusline } from "./statusline/index.tsx";
import { todos } from "./todos/index.tsx";
import { toolCards } from "./tool-cards/index.tsx";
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
