import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { BundleOutcomeNote, BundleReviewSheet } from "../extensions/bundle-views.tsx";
import { BundleWorkspace } from "../extensions/bundle-preview.tsx";
import type { OnboardingPage } from "./page.ts";

export function BundlesStep({
  page,
  available,
  compact,
  focus,
}: {
  readonly page: OnboardingPage;
  /** Columns the workspace may use. */
  readonly available: number;
  /** A short screen: compact rows. */
  readonly compact: boolean;
  /** The keys reach the grid, so it draws its cursor; a focused button takes the cue instead. */
  readonly focus: boolean;
}): ReactElement {
  const { bundles } = page;
  const outcome = useStore(bundles.state, (s) => s.outcome);
  return (
    <>
      {outcome !== undefined && <BundleOutcomeNote outcome={outcome} />}
      <BundleWorkspace
        bundles={bundles}
        available={available}
        focus={focus}
        compact={compact}
        keyed
      />
      <BundleReviewSheet bundles={bundles} onInstall={() => page.installBundles()} />
    </>
  );
}
