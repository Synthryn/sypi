import type { ContributionRecord } from "../../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import type { PluginViews, ViewDelivery } from "../../runtime/plugin-views.ts";
import { newestPerView } from "./text.ts";

/**
 * A package view placed on the `running-work` surface is not a panel: the host draws its text in
 * the status line, one segment per view, and the newest publication wins (a package that publishes
 * empty text hides it).
 */
const SURFACE = "running-work";

const keyOf = (packageId: string, viewId: string): string => `${packageId}/${viewId}`;

/** The `<package>/<view>` of every live view placed on the status surface. */
export function statusViewKeys(records: readonly ContributionRecord[]): ReadonlySet<string> {
  return new Set(
    records.flatMap((record) =>
      record.state === "eligible" &&
      record.descriptor.kind === "view" &&
      record.descriptor.placement.surface === SURFACE
        ? [keyOf(record.key.packageId, record.descriptor.viewId)]
        : [],
    ),
  );
}

const statusKey = (delivery: ViewDelivery): string | undefined =>
  delivery.delivery.kind === "notification"
    ? undefined
    : keyOf(delivery.delivery.view.scope.pluginId, delivery.delivery.view.scope.viewId);

/** The deliveries that are panels, in publication order. */
export function panelDeliveries(views: PluginViews): readonly ViewDelivery[] {
  const status = statusViewKeys(views.records());
  return views.deliveries().filter((delivery) => !status.has(statusKey(delivery) ?? ""));
}

const textOf = (node: PublicClientNode): string =>
  node.kind === "text"
    ? node.text
    : node.kind === "group"
      ? node.children.map(textOf).join(" ")
      : "";

/** The status segments the packages publish now: `<package>/<view>` and its one line. */
export function statusLines(views: PluginViews): readonly { id: string; text: string }[] {
  const status = statusViewKeys(views.records());
  return newestPerView(views.deliveries()).flatMap((delivery) => {
    const key = statusKey(delivery);
    if (key === undefined || !status.has(key) || delivery.delivery.kind === "notification")
      return [];
    const text = textOf(delivery.delivery.view.root).replaceAll(/\s+/gu, " ").trim();
    return [{ id: key.replace("/", "."), text }];
  });
}
