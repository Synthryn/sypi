import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Segmented } from "../../ui/list.tsx";
import { BundleActions, BundleGrid, BundleOutcomeNote, BundleReviewBody } from "./bundle-views.tsx";
import type { Bundles } from "./bundles.ts";

/**
 * Extensions and Bundles; hidden once the runtime is known to offer no bundle, so a plain manager has
 * no tab to tap. Kept while the list is still loading, so the strip never pops in above a control
 * that was already drawn and moves it under a click.
 */
export function ManagerTabs({
  bundles,
  tab,
  onTab,
}: {
  readonly bundles: Bundles;
  readonly tab: "extensions" | "bundles";
  readonly onTab: (tab: "extensions" | "bundles") => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const offered = useStore(
    bundles.state,
    (s) => s.bundles.length > 0 || s.status === "idle" || s.status === "loading",
  );
  if (!offered && tab === "extensions") return null;
  const ids = ["extensions", "bundles"] as const;
  // Tab reaches each segment; the arrows move between them as in any tab strip.
  const onKeyDown = (event: { key: string; preventDefault(): void; stopPropagation(): void }) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next = ids[ids.indexOf(tab) + step];
    if (step === 0 || next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    onTab(next);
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
          label: config.onboarding.text[`${id}Tab`] ?? id,
        }))}
      />
    </div>
  );
}

/**
 * The Bundles tab. The combined review replaces the list in place (a second modal over the sheet
 * made SyTUI reject the stacked scopes). A sheet shows the actions in its footer (`inline` false);
 * the Settings section has no footer, so they sit in the page.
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
      <BundleGrid bundles={bundles} available={columns - 8} removable />
    </>
  );
}
