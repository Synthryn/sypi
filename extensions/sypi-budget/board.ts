/**
 * The `/budget` report: where the tokens went, what the window holds, what the
 * cache did, and how far the estimate can be trusted.
 *
 * One report, built once as data and rendered twice — the board and the
 * headless fallback read the same rows, so a surface with no terminal cannot
 * drift from the one with one. Rows carry a summary that stands alone and a
 * detail that only costs rendering when the cursor is on it.
 */
import type { Component } from "@synthryn/sypi-tui";
import { ListSurface } from "../../core/tui/shell/surface.ts";
import { span, type StyledText } from "../../core/tui/span.ts";
import { surfaceComponent } from "../../core/tui/shell/mount.ts";
import type { Fg } from "../../core/card.ts";
import { describeCount, PREFIX_AGGREGATE_BOUND, type TokenCount } from "../../core/tokens.ts";
import { contributions, formatReconciliation, largestReducible, reconcile } from "./attribution.ts";
import type { ConversationLedger, PrefixPlan } from "./budget.ts";
import type { BreakpointPlan } from "./breakpoints.ts";
import { formatBreakpointPlan } from "./breakpoints.ts";
import type { CacheHistory } from "./cachestate.ts";
import { formatCacheVerdict } from "./cachestate.ts";
import type { EstimatorDrift } from "./drift.ts";
import { formatDrift } from "./drift.ts";

/** Everything the report reads, rebuilt from live state on each open. */
export interface BudgetState {
  readonly count: TokenCount;
  readonly plan: PrefixPlan | undefined;
  readonly measuredPrefix: number;
  readonly ledger: ConversationLedger | undefined;
  readonly breakpoints: BreakpointPlan | undefined;
  readonly cache: CacheHistory;
  readonly drift: EstimatorDrift;
  readonly rewrites: readonly string[];
  readonly compactAtPressure: number;
}

/** One report row: a headline that stands alone, and lines behind it. */
export interface ReportRow {
  readonly label: string;
  readonly summary: string;
  readonly detail: readonly string[];
}

const EMPTY_STATE = "budget: nothing measured yet - the first request seals the prefix";

function compact(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
}

function percent(fraction: number): string {
  return `${(fraction * 100).toFixed(0)}%`;
}

function prefixRow(state: BudgetState): ReportRow {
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

function sourceRows(state: BudgetState): readonly ReportRow[] {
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

function windowRow(state: BudgetState): ReportRow | undefined {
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

function cacheRow(state: BudgetState): ReportRow {
  const detail: string[] = [];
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

function estimatorRow(state: BudgetState): ReportRow {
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
export function reportRows(state: BudgetState): readonly ReportRow[] {
  const rows: ReportRow[] = [prefixRow(state)];
  const window = windowRow(state);
  if (window !== undefined) rows.push(window);
  rows.push(cacheRow(state), estimatorRow(state));
  rows.push(...sourceRows(state));
  return rows;
}

/** The report as plain lines, for a session with no terminal to draw on. */
export function reportText(state: BudgetState): string {
  return reportRows(state)
    .map((row) => [`${row.label}: ${row.summary}`, ...row.detail.map((line) => `  ${line}`)])
    .flat()
    .join("\n");
}

function header(row: ReportRow): StyledText {
  return [row.label, span("dim", ` · ${row.summary}`)];
}

/** A mounted report: the component to render, and the legend its table advertises. */
export interface BudgetBoard {
  readonly component: Component;
  /** Generated from the binding table, so what is advertised is what is accepted. */
  readonly legend: (width: number) => string[];
}

/**
 * The board's inner surface. Built on the shared list surface, so the cursor,
 * the wheel, the click and the legend all come from one binding table rather
 * than from a hand-written key handler that would only serve one device. The
 * legend is handed back for the centered frame's footer instead of being drawn
 * inside the body, which is also why the surface does not draw its own.
 */
export function buildBudgetBoard(
  state: BudgetState,
  fg: Fg,
  done: () => void,
  budget: number,
): BudgetBoard {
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
      detail: (): readonly StyledText[] => row.detail.map((line) => span("dim", line)),
    })),
  );
  return {
    component: surfaceComponent(surface),
    legend: (width: number): string[] => [surface.legend(width)],
  };
}
