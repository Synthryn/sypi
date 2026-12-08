import type { ContributionRecord } from "../../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PluginViews, ViewDelivery } from "../../runtime/plugin-views.ts";
import { GHOST_SURFACE, WORDS_SURFACE, surfaceViewKeys, textOf } from "./status.ts";
import { newestPerView } from "./text.ts";

const MAX_CHARS = 400;
const MAX_WORDS_CHARS = 32_768;

/** The `<package>/<view>` of every live view placed on the ghost-text surface. */
export const ghostViewKeys = (records: readonly ContributionRecord[]): ReadonlySet<string> =>
  surfaceViewKeys(records, GHOST_SURFACE);

/** The suggestion a package publishes now, on one line; empty when none is offered (a blank publication withdraws it). */
export function ghostSuggestion(views: PluginViews): string {
  const ghost = ghostViewKeys(views.records());
  const shown = newestPerView(views.deliveries()).filter(
    (delivery: ViewDelivery) =>
      delivery.delivery.kind !== "notification" &&
      ghost.has(`${delivery.delivery.view.scope.pluginId}/${delivery.delivery.view.scope.viewId}`),
  );
  const last = shown.at(-1)?.delivery;
  if (last === undefined || last.kind === "notification") return "";
  return textOf(last.view.root).replaceAll(/\s+/gu, " ").trim().slice(0, MAX_CHARS);
}

/**
 * The vocabulary a package publishes now for completing the word being typed: the shortest prefix
 * to complete, then candidate words, best first, all separated by spaces. Empty when none is offered.
 */
export function wordVocabulary(views: PluginViews): string {
  const words = surfaceViewKeys(views.records(), WORDS_SURFACE);
  const last = newestPerView(views.deliveries())
    .filter(
      (delivery: ViewDelivery) =>
        delivery.delivery.kind !== "notification" &&
        words.has(
          `${delivery.delivery.view.scope.pluginId}/${delivery.delivery.view.scope.viewId}`,
        ),
    )
    .at(-1)?.delivery;
  if (last === undefined || last.kind === "notification") return "";
  return textOf(last.view.root).replaceAll(/\s+/gu, " ").trim().slice(0, MAX_WORDS_CHARS);
}
