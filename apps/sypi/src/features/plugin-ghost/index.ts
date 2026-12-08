import type { Settings } from "../../config/settings.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { Feature } from "../feature.ts";
import { composerGhostText } from "../../config/domains/plugin-ghost.ts";
import { ghostSuggestion, wordVocabulary } from "../plugin-views/ghost.ts";

/**
 * Keeps `composerGhost` (the one suggestion a package offers for the empty message box, drawn
 * dimmed by the composer) and `composerWords` (the vocabulary one offers for completing the word being typed) in step with what packages publish on the `composer-ghost` surface. With
 * `composer.ghostText` off nothing is offered.
 */
export function pluginGhostFeature(deps: {
  readonly views: PluginViews;
  readonly settings: Settings;
}): Feature {
  return {
    id: "plugin-ghost",
    install({ app }) {
      const sync = (): void => {
        const text = !deps.settings.get(composerGhostText) ? "" : ghostSuggestion(deps.views);
        const words = !deps.settings.get(composerGhostText) ? "" : wordVocabulary(deps.views);
        app.set((state) =>
          (state.composerGhost ?? "") === text && (state.composerWords ?? "") === words
            ? state
            : { ...state, composerGhost: text, composerWords: words },
        );
      };
      const stopViews = deps.views.subscribe(sync);
      const stopSettings = deps.settings.observe(sync);
      sync();
      return () => {
        stopViews();
        stopSettings();
        app.set((state) => ({ ...state, composerGhost: "", composerWords: "" }));
      };
    },
  };
}
