import type { ContributionRecord } from "../../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import type { PluginViews, ViewDelivery } from "../../runtime/plugin-views.ts";
import { newestPerView } from "./text.ts";

/**
 * A package view placed on the `running-work` surface is not a panel: the host draws its text in
 * the status line, one segment per view, and the newest publication wins (a package that publishes
 * empty text hides it).
 */
const SURFACE = "running-work";
/** The surface of the one suggestion a package offers for the empty message box. */
export const GHOST_SURFACE = "composer-ghost";
/** The surface of the vocabulary a package offers for completing the word being typed. */
export const WORDS_SURFACE = "composer-words";

const keyOf = (packageId: string, viewId: string): string => `${packageId}/${viewId}`;

/** The `<package>/<view>` of every live view placed on `surface`. */
export function surfaceViewKeys(
  records: readonly ContributionRecord[],
  surface: string,
): ReadonlySet<string> {
  return new Set(
    records.flatMap((record) =>
      record.state === "eligible" &&
      record.descriptor.kind === "view" &&
      record.descriptor.placement.surface === surface
        ? [keyOf(record.key.packageId, record.descriptor.viewId)]
        : [],
    ),
  );
}

/** The `<package>/<view>` of every live view placed on the status surface. */
export const statusViewKeys = (records: readonly ContributionRecord[]): ReadonlySet<string> =>
  surfaceViewKeys(records, SURFACE);

const statusKey = (delivery: ViewDelivery): string | undefined =>
  delivery.delivery.kind === "notification"
    ? undefined
    : keyOf(delivery.delivery.view.scope.pluginId, delivery.delivery.view.scope.viewId);

/** The deliveries that are panels, in publication order: views on the status, ghost-text and word surfaces are drawn elsewhere. */
export function panelDeliveries(views: PluginViews): readonly ViewDelivery[] {
  const records = views.records();
  const status = statusViewKeys(records);
  const ghost = surfaceViewKeys(records, GHOST_SURFACE);
  const words = surfaceViewKeys(records, WORDS_SURFACE);
  return views.deliveries().filter((delivery) => {
    const key = statusKey(delivery) ?? "";
    return !status.has(key) && !ghost.has(key) && !words.has(key);
  });
}

export const textOf = (node: PublicClientNode): string =>
  node.kind === "text"
    ? node.text
    : node.kind === "group"
      ? node.children.map(textOf).join(" ")
      : "";

export type StatusTone = "neutral" | "info" | "success" | "warning" | "danger";
const SEVERITY: readonly StatusTone[] = ["neutral", "info", "success", "warning", "danger"];

/** A `badges` root is a toned segment: its labels are the text, its most severe tone the segment's. */
function tonedOf(node: PublicClientNode): { text: string; tone: StatusTone } | undefined {
  if (node.kind !== "badges") return undefined;
  const tone = node.items.reduce<StatusTone>(
    (worst, item) => (SEVERITY.indexOf(item.tone) > SEVERITY.indexOf(worst) ? item.tone : worst),
    "neutral",
  );
  return { text: node.items.map((item) => item.label).join(" "), tone };
}

/** The status segments the packages publish now: `<package>/<view>`, its one line, its tone and the own command a press runs. */
export function statusLines(views: PluginViews): readonly {
  id: string;
  packageId: string;
  text: string;
  tone: StatusTone;
  press?: string;
}[] {
  const records = views.records();
  const status = statusViewKeys(records);
  return newestPerView(views.deliveries()).flatMap((delivery) => {
    const key = statusKey(delivery);
    if (key === undefined || !status.has(key) || delivery.delivery.kind === "notification")
      return [];
    const { root, scope } = delivery.delivery.view;
    const toned = tonedOf(root);
    const text = (toned?.text ?? textOf(root)).replaceAll(/\s+/gu, " ").trim();
    const press = records.find(
      (record) =>
        record.state === "eligible" &&
        record.descriptor.kind === "view" &&
        record.key.packageId === scope.pluginId &&
        record.descriptor.viewId === scope.viewId,
    )?.descriptor;
    return [
      {
        id: key.replace("/", "."),
        packageId: scope.pluginId,
        text,
        tone: toned?.tone ?? "neutral",
        ...(press?.kind === "view" && press.pressCommand !== undefined
          ? { press: press.pressCommand }
          : {}),
      },
    ];
  });
}
