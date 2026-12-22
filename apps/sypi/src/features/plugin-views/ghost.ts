import type { PluginViews, ViewDelivery } from "../../runtime/plugin-views.ts";
import { GHOST_SURFACE, WORDS_SURFACE, surfaceViewKeys, textOf } from "./status.ts";
import { newestPerView } from "./text.ts";

const MAX_CHARS = 400;
const MAX_WORDS_CHARS = 32_768;

/** The text of the newest live view placed on `surface`, on one line; empty when there is none. */
function published(views: PluginViews, surface: string, limit: number): string {
  const keys = surfaceViewKeys(views.records(), surface);
  const last = newestPerView(views.deliveries())
    .filter(
      (delivery: ViewDelivery) =>
        delivery.delivery.kind !== "notification" &&
        keys.has(`${delivery.delivery.view.scope.pluginId}/${delivery.delivery.view.scope.viewId}`),
    )
    .at(-1)?.delivery;
  if (last === undefined || last.kind === "notification") return "";
  return textOf(last.view.root).replaceAll(/\s+/gu, " ").trim().slice(0, limit);
}

/** The suggestion a package publishes now; empty when none is offered (a blank publication withdraws it). */
export const ghostSuggestion = (views: PluginViews): string =>
  published(views, GHOST_SURFACE, MAX_CHARS);

/**
 * The vocabulary a package publishes now for completing the word being typed: the shortest prefix
 * to complete, then candidate words, best first, all separated by spaces.
 */
export const wordVocabulary = (views: PluginViews): string =>
  published(views, WORDS_SURFACE, MAX_WORDS_CHARS);
