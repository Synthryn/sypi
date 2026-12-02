import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Segmented } from "../../ui/list.tsx";
import { BundleGrid, BundleOutcomeNote, BundleReviewSheet } from "./bundle-views.tsx";
import { missingPlugins, type Bundles } from "./bundles.ts";
import { Button } from "../../ui/button.tsx";
import { Row } from "./kit.tsx";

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

export function BundlesPanel({ bundles }: { readonly bundles: Bundles }): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const { columns } = useRenderContext().viewport;
  const state = useStore(bundles.state, (s) => s);
  const count = missingPlugins(state, state.chosen).length;
  return (
    <>
      <span className="text-subtle break-words">{text["bundlesBody"]}</span>
      {state.outcome !== undefined && <BundleOutcomeNote outcome={state.outcome} />}
      {state.chosen.length > 0 && (
        <Row>
          <Button
            size="compact"
            variant="primary"
            disabled={state.busy}
            label={fill(text["bundleReview"] ?? "", { count })}
            onPress={() => void bundles.reviewChosen()}
          />
        </Row>
      )}
      <BundleGrid bundles={bundles} available={columns - 8} removable />
      <BundleReviewSheet bundles={bundles} />
    </>
  );
}
