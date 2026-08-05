/**
 * Whether this line has ever cut a `vMAJOR.MINOR.PATCH` release.
 *
 * `check-spec` compares the tree against the newest release tag reachable from
 * HEAD. An empty tag lookup cannot tell "nothing has been released yet" apart
 * from a shallow clone, an unfetched tag namespace, or a deleted tag, so the
 * answer is recorded here rather than inferred: with no baseline the release
 * comparison does not apply, and with one a missing tag is a failure, not a
 * skip. The annotation keeps the constant a `boolean` so both arms of the
 * check stay reachable to the type checker.
 *
 * Set this to `true` in the commit that cuts the first release. check-spec
 * fails while the constant and the checkout disagree in either direction, so
 * the flip cannot be forgotten and cannot be left stale.
 */
export const RELEASE_TAGGED: boolean = false;

/** Named in failure messages so the remedy points at the file to edit. */
export const RELEASE_BASELINE_PATH = "tooling/release/release-baseline.ts";
