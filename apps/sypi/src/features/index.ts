import type { Feature, FeatureContext } from "./feature.ts";

/** Built-in features, installed in order. Each lives in `features/<id>/`. */
export const FEATURES: readonly Feature[] = [];

/** Installs every built-in feature; the result uninstalls them in reverse order. */
export function installFeatures(
  context: FeatureContext,
  features: readonly Feature[] = FEATURES,
): () => void {
  const undo = features.map((feature) => feature.install(context));
  return () => {
    for (const step of undo.toReversed()) step();
  };
}
