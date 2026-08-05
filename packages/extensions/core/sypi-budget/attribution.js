/**
 * Where the prefix tokens went, and proof that the answer is complete.
 *
 * Attribution that does not reconcile is decoration: a breakdown summing to
 * less than the real prefix invites the reader to trust a number that is
 * missing whatever was never carved. So the residue — measured prefix minus
 * everything attributed — is a row of the report rather than a rounding error,
 * and it is checked against the estimator's own aggregate bound. Inside the
 * bound the breakdown is complete and the gap is estimator noise; outside it,
 * something real is being injected that no source declared, and the surface
 * says so instead of quietly absorbing it.
 *
 * Reduction is ranked on what a user can actually drop. The system prompt is
 * the largest row in almost every session and is also the one row nobody can
 * remove, so ranking on raw size would name it every time and be useless.
 */
import { PREFIX_AGGREGATE_BOUND } from "@synthryn/sypi-ai";
/**
 * Flatten a plan into attributed lines: every admitted source, and every part
 * of one that declared parts. Parts are emitted alongside their group rather
 * than instead of it, so a reader can read either level; `share` is computed
 * against the top-level total so the group rows alone sum to one.
 */
export function contributions(plan) {
  const total = plan.admitted.reduce((sum, source) => sum + source.estimate, 0);
  const share = (estimate) => (total <= 0 ? 0 : estimate / total);
  const rows = [];
  for (const source of ranked(plan.admitted)) {
    rows.push({
      id: source.id,
      label: source.label,
      estimate: source.estimate,
      share: share(source.estimate),
      reducible: !source.required,
      parent: undefined,
    });
    for (const part of source.parts ?? []) {
      rows.push({
        id: part.id,
        label: part.label,
        estimate: part.estimate,
        share: share(part.estimate),
        reducible: !source.required,
        parent: source.id,
      });
    }
  }
  return rows;
}
function ranked(sources) {
  return [...sources].toSorted((a, b) => b.estimate - a.estimate || a.id.localeCompare(b.id));
}
/**
 * Check the breakdown against the prefix that was actually assembled.
 * `measured` is the preflight estimate of the whole prefix, counted once over
 * the joined text rather than summed per source — which is the point: the two
 * paths only agree if nothing was missed.
 */
export function reconcile(plan, measured, bound = PREFIX_AGGREGATE_BOUND) {
  const attributed = plan.admitted.reduce((sum, source) => sum + source.estimate, 0);
  const residue = measured - attributed;
  const relative = measured <= 0 ? 0 : Math.abs(residue) / measured;
  return { attributed, measured, residue, relative, bound, complete: relative <= bound };
}
/** One lowercase line: how much is attributed, and whether anything is missing. */
export function formatReconciliation(report) {
  const pct = `${(report.relative * 100).toFixed(1)}%`;
  const limit = `${(report.bound * 100).toFixed(0)}%`;
  if (report.complete) {
    return `${report.attributed} of ${report.measured} prefix tokens attributed, ${pct} unaccounted within the ${limit} bound`;
  }
  const direction =
    report.residue > 0 ? "more than any source declared" : "less than sources claim";
  return `${report.attributed} of ${report.measured} prefix tokens attributed - the prefix carries ${pct} ${direction}, past the ${limit} bound`;
}
/**
 * The largest contributor a user can actually do something about, or undefined
 * when nothing reducible was admitted.
 */
export function largestReducible(rows) {
  return rows
    .filter((row) => row.reducible && row.parent === undefined)
    .toSorted((a, b) => b.estimate - a.estimate)[0];
}
