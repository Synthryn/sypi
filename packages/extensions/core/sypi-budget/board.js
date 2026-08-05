import { describeCount, PREFIX_AGGREGATE_BOUND } from "@synthryn/sypi-ai";
import { ListSurface, span, surfaceComponent } from "@synthryn/sypi-coding-agent/extension-ui";
import { contributions, formatReconciliation, largestReducible, reconcile } from "./attribution.js";
import { formatBreakpointPlan } from "./breakpoints.js";
import { formatCacheVerdict } from "./cachestate.js";
import { formatDrift } from "./drift.js";
const EMPTY_STATE = "budget: nothing measured yet - the first request seals the prefix";
function compact(tokens) {
  if (tokens < 1000) return String(tokens);
  return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
}
function percent(fraction) {
  return `${(fraction * 100).toFixed(0)}%`;
}
function prefixRow(state) {
  const plan = state.plan;
  if (plan === undefined) {
    return {
      label: "prefix",
      summary: "not sealed yet",
      detail: [
        "the first request of the session seals the prefix and records what was admitted",
        "nothing is injected by this domain until then, so there is nothing to attribute",
      ],
    };
  }
  const rows = contributions(plan);
  const report = reconcile(plan, state.measuredPrefix, PREFIX_AGGREGATE_BOUND);
  const biggest = largestReducible(rows);
  const detail = [formatReconciliation(report)];
  if (biggest !== undefined) {
    detail.push(
      `largest reducible source: ${biggest.label} at ${compact(biggest.estimate)} tokens, ${percent(biggest.share)} of the prefix`,
    );
  }
  for (const decision of plan.decisions) {
    if (decision.outcome === "required" || decision.outcome === "admitted") continue;
    detail.push(`${decision.label} not injected - ${decision.reason}`);
  }
  if (plan.overflow > 0) {
    detail.push(
      `required sources exceed the budget by ${plan.overflow} tokens - raise budget.prefixTokens`,
    );
  }
  return {
    label: "prefix",
    summary: `${compact(plan.estimate)} estimated, ${compact(plan.spent)} worst-case of ${compact(plan.budget)} budget`,
    detail,
  };
}
function sourceRows(state) {
  const plan = state.plan;
  if (plan === undefined) return [];
  const rows = contributions(plan);
  return rows
    .filter((row) => row.parent === undefined)
    .map((row) => {
      const parts = rows.filter((part) => part.parent === row.id);
      const detail =
        parts.length === 0
          ? [
              row.reducible
                ? "optional - dropping it frees the whole row"
                : "required - not droppable",
            ]
          : parts.slice(0, 12).map((part) => `${part.label} - ${compact(part.estimate)} tokens`);
      if (parts.length > 12) detail.push(`+${parts.length - 12} more`);
      return {
        label: row.label,
        summary: `${compact(row.estimate)} tokens, ${percent(row.share)} of the prefix`,
        detail,
      };
    });
}
function windowRow(state) {
  const ledger = state.ledger;
  if (ledger === undefined) return undefined;
  const release = ledger.releasePlan(state.compactAtPressure);
  const detail = [
    `${compact(ledger.requestTokens())} worst-case tokens per request, sealed prefix included`,
    `${compact(Math.max(ledger.headroom(), 0))} tokens of headroom left`,
  ];
  detail.push(
    release.length === 0
      ? `under the ${percent(state.compactAtPressure)} release threshold - compaction is not needed`
      : `over the ${percent(state.compactAtPressure)} release threshold - compaction has to free ${release.length} items, largest first`,
  );
  for (const item of release.slice(0, 5)) {
    detail.push(`${item.id} (${item.kind}) - ${compact(item.worstCase)} tokens`);
  }
  return {
    label: "conversation window",
    summary: `${compact(ledger.resident())} resident tokens, ${percent(ledger.pressure())} full`,
    detail,
  };
}
function cacheRow(state) {
  const detail = [];
  const plan = state.breakpoints;
  if (plan !== undefined) {
    detail.push(formatBreakpointPlan(plan));
    for (const row of plan.alignment) detail.push(`${row.segment} - ${row.reason}`);
  }
  for (const verdict of state.cache.recent().slice(0, 6)) {
    detail.push(formatCacheVerdict(verdict));
  }
  for (const line of state.rewrites.slice(0, 6)) detail.push(line);
  if (detail.length === 0) detail.push("no cache activity measured yet");
  return { label: "cache", summary: state.cache.summary(), detail };
}
function estimatorRow(state) {
  const report = state.drift.report(state.count.family);
  const detail = [
    formatDrift(report) ??
      "no provider counts reconciled yet - the published bound stands unchecked",
    `prefix aggregate bound ${percent(PREFIX_AGGREGATE_BOUND)}, per-source bound ${percent(state.count.bound)}`,
  ];
  if (state.count.source === "estimate") {
    detail.push(
      "this model matches no calibrated family - set budget.families to pin one and narrow the bound",
    );
  }
  return { label: "estimator", summary: describeCount(state.count), detail };
}
/** The whole report as data. Order is fixed: spend, then sources, then trust. */
export function reportRows(state) {
  const rows = [prefixRow(state)];
  const window = windowRow(state);
  if (window !== undefined) rows.push(window);
  rows.push(cacheRow(state), estimatorRow(state));
  rows.push(...sourceRows(state));
  return rows;
}
/** The report as plain lines, for a session with no terminal to draw on. */
export function reportText(state) {
  return reportRows(state)
    .map((row) => [`${row.label}: ${row.summary}`, ...row.detail.map((line) => `  ${line}`)])
    .flat()
    .join("\n");
}
function header(row) {
  return [row.label, span("dim", ` · ${row.summary}`)];
}
/**
 * The board's inner surface. Built on the shared list surface, so the cursor,
 * the wheel, the click and the legend all come from one binding table rather
 * than from a hand-written key handler that would only serve one device. The
 * legend is handed back for the centered frame's footer instead of being drawn
 * inside the body, which is also why the surface does not draw its own.
 */
export function buildBudgetBoard(state, fg, done, budget) {
  const rows = reportRows(state);
  const surface = new ListSurface({
    id: "budget",
    pointer: "full",
    fg,
    density: "compact",
    budget,
    showLegend: false,
    emptyState: span("dim", EMPTY_STATE),
    onCancel: done,
  });
  surface.setItems(
    rows.map((row) => ({
      header: header(row),
      detail: () => row.detail.map((line) => span("dim", line)),
    })),
  );
  return {
    component: surfaceComponent(surface),
    legend: (width) => [surface.legend(width)],
  };
}
