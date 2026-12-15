import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import {
  BundleOutcomeNote,
  BundleReviewBody,
  BundleReviewButtons,
} from "../extensions/bundle-views.tsx";
import { BundleWorkspace } from "../extensions/bundle-preview.tsx";
import type { OnboardingPage } from "./page.ts";

/**
 * The bundles step: preset bundles + custom selection on the left, live plain-language
 * "What they may do" capability preview on the right, then one combined review before install.
 */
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
  const { review, outcome, busy } = useStore(bundles.state, (s) => s);
  if (review !== undefined)
    return (
      <>
        <BundleReviewBody bundles={bundles} />
        <BundleReviewButtons bundles={bundles} count={review.reviews.length} busy={busy} />
      </>
    );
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
    </>
  );
}
