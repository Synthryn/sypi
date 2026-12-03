import type { ContributionRecord } from "../../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PluginViews, ViewDelivery } from "../../runtime/plugin-views.ts";
import { GHOST_SURFACE, surfaceViewKeys, textOf } from "./status.ts";
import { newestPerView } from "./text.ts";

const MAX_CHARS = 400;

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
