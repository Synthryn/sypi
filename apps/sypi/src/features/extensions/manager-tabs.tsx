import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Segmented } from "../../ui/index.ts";
import { BundleActions, BundleOutcomeNote, BundleReviewBody } from "./bundle-views.tsx";
import { BundleWorkspace } from "./bundle-preview.tsx";
import type { Bundles } from "./bundles.ts";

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
  readonly tab: "extensions" | "bundles";
  readonly onTab: (tab: "extensions" | "bundles") => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const bundleCount = useStore(bundles.state, (s) => s.bundles.length);
  const bundleStatus = useStore(bundles.state, (s) => s.status);
  const offered = bundleCount > 0 || bundleStatus === "idle" || bundleStatus === "loading";
  if (!offered && tab === "extensions") return null;
  const ids = ["extensions", "bundles"] as const;
  const onKeyDown = (event: { key: string; preventDefault(): void; stopPropagation(): void }) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next = ids[ids.indexOf(tab) + step];
    if (step === 0 || next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    onTab(next);
  };
  const labelFor = (id: "extensions" | "bundles"): string => {
    const base = config.onboarding.text[`${id}Tab`] ?? id;
    if (id === "extensions" && pluginCount !== undefined && pluginCount > 0)
      return `${base} (${pluginCount})`;
    if (id === "bundles" && bundleCount > 0) return `${base} (${bundleCount})`;
    return base;
  };
  return (
    <div className="order-first flex flex-row" onKeyDown={onKeyDown}>
      <Segmented
        testId="extensions-tab"
        label={labels.title}
        value={tab}
        onChange={(id) => onTab(id as "extensions" | "bundles")}
        segments={ids.map((id) => ({
          id,
          label: labelFor(id),
        }))}
      />
    </div>
  );
}

/**
 * The Bundles tab: 2-pane bundle picker with live plain-language capability preview, plus combined
 * review and install actions.
 */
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
      <BundleWorkspace bundles={bundles} available={columns - 8} removable />
    </>
  );
}
