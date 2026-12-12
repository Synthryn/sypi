import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import {
  BundleGrid,
  BundleOutcomeNote,
  BundleReviewBody,
  BundleReviewButtons,
} from "../extensions/bundle-views.tsx";
import type { OnboardingPage } from "./page.ts";

/** The bundles step: large cards to tap, then one review of every plugin they would install. */
export function BundlesStep({
  page,
  available,
  compact,
  focus,
}: {
  readonly page: OnboardingPage;
  /** Columns the cards may use. */
  readonly available: number;
  /** A short screen: one row per card. */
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
      <BundleGrid bundles={bundles} available={available} focus={focus} compact={compact} keyed />
    </>
  );
}
