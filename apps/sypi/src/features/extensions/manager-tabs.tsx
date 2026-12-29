import { useState, type ReactElement } from "react";
import { useRenderContext, type DirectLayoutEvent } from "@synthryn/sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { TabStrip } from "../../ui/tabs.tsx";
import { BundleActions, BundleOutcomeNote, BundleReviewBody } from "./bundle-views.tsx";
import { BundleWorkspace } from "./bundle-preview.tsx";
import type { Bundles } from "./bundles.ts";

export type ManagerTab = "extensions" | "bundles";

/**
 * Plugins and Bundles tab strip with live counts; hidden once the runtime is known to offer no
 * bundles, so a plain manager has no tab to tap. Kept while the list is still loading so the strip
 * never pops in above a control that was already drawn.
 */
export function ManagerTabs({
  bundles,
  pluginCount,
  tab,
  onTab,
}: {
  readonly bundles: Bundles;
  readonly pluginCount?: number;
  readonly tab: ManagerTab;
  readonly onTab: (tab: ManagerTab) => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const bundleCount = useStore(bundles.state, (s) => s.bundles.length);
  const bundleStatus = useStore(bundles.state, (s) => s.status);
  const offered = bundleCount > 0 || bundleStatus === "idle" || bundleStatus === "loading";
  if (!offered && tab === "extensions") return null;
  const labelFor = (id: ManagerTab): string => {
    const base = config.onboarding.text[`${id}Tab`] ?? id;
    if (id === "extensions" && pluginCount !== undefined && pluginCount > 0)
      return `${base} (${pluginCount})`;
    if (id === "bundles" && bundleCount > 0) return `${base} (${bundleCount})`;
    return base;
  };
  return (
    <TabStrip
      className="order-first"
      testId="extensions-tab"
      label={labels.title}
      selected={tab}
      onSelect={(id) => onTab(id as ManagerTab)}
      items={(["extensions", "bundles"] as const).map((id) => ({ id, label: labelFor(id) }))}
    />
  );
}

export function BundlesPanel({
  bundles,
  inline,
}: {
  readonly bundles: Bundles;
  readonly inline: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const { columns } = useRenderContext().viewport;
  // The sheet or page is narrower than the window: the cards are laid out in the box they get.
  const [room, setRoom] = useState<number>();
  const { review, outcome } = useStore(bundles.state, (s) => s);
  const actions = inline && <BundleActions bundles={bundles} />;
  if (review !== undefined)
    return (
      <>
        <BundleReviewBody bundles={bundles} />
        {actions}
      </>
    );
  return (
    <>
      <span className="text-subtle break-words">{text["bundlesBody"]}</span>
      {outcome !== undefined && <BundleOutcomeNote outcome={outcome} />}
      {actions}
      <div
        className="flex flex-col w-full min-w-0"
        onLayoutChange={(event: DirectLayoutEvent) => setRoom(event.contentRect.width)}
      >
        <BundleWorkspace bundles={bundles} available={room ?? columns} removable />
      </div>
    </>
  );
}
