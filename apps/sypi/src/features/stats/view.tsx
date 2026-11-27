import { useMemo, type ReactElement } from "react";
import { Chart, useRenderContext } from "sytui";
import type { StatsConfig, StatsMetric, StatsRange } from "../../config/domains/stats.ts";
import { useStore, type Store } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { PageShell, type PageKey } from "../page-shell.tsx";
import { fill } from "../session-commands/model.ts";
import { Card, Chip } from "../ui.tsx";
import { aggregate, type DayFigures, type StatsReport } from "./aggregate.ts";
import type { StatsBook } from "./book.ts";
import { formatCost, formatShare, formatTokens } from "./format.ts";
import { Grid } from "./grid.tsx";
import { METRICS, type StatsState } from "./page.ts";

export interface StatsActions {
  readonly close: () => void;
  /** Reads more saved history. */
  readonly read: () => void;
}

const RANGES: readonly StatsRange[] = ["short", "medium", "long"];

/** The heading and the number of a day for one chart. */
function chartOf(
  ui: StatsConfig,
  metric: StatsMetric,
): { readonly heading: string; readonly value: (day: DayFigures) => number } {
  const rate = ui.currencyRate;
  switch (metric) {
    case "tokens":
      return { heading: ui.tokensHeading, value: (day) => day.tokens };
    case "cost":
      return { heading: ui.costHeading, value: (day) => day.cost * rate };
    case "sessions":
      return { heading: ui.sessionsHeading, value: (day) => day.sessions };
    case "messages":
      return { heading: ui.messagesHeading, value: (day) => day.messages };
  }
}

function Figure({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex flex-row gap-1 shrink-0">
      <span className="text-subtle">{label}</span>
      <span className="text-ink">{value}</span>
    </div>
  );
}

function Summary({ report, ui }: { readonly report: StatsReport; readonly ui: StatsConfig }) {
  const cost =
    report.cost === null
      ? ui.missing
      : report.costPartial
        ? fill(ui.partialCost, { value: formatCost(report.cost, ui) })
        : formatCost(report.cost, ui);
  return (
    <div className="flex flex-row flex-wrap gap-x-4">
      <Figure label={ui.requests} value={formatTokens(report.requests, ui)} />
      <Figure label={ui.input} value={formatTokens(report.input, ui)} />
      <Figure label={ui.output} value={formatTokens(report.output, ui)} />
      <Figure label={ui.cost} value={cost} />
      <Figure
        label={ui.cacheHit}
        value={report.cacheHit === null ? ui.missing : formatShare(report.cacheHit)}
      />
      <Figure label={ui.sessions} value={String(report.sessions)} />
      <Figure label={ui.messages} value={formatTokens(report.messages, ui)} />
    </div>
  );
}

function Tables({ report, ui }: { readonly report: StatsReport; readonly ui: StatsConfig }) {
  const { columns } = useRenderContext().viewport;
  const wide = columns >= ui.sideBySide;
  // Cells inside a card: its border and padding take 4, the gap between two cards 1.
  const width = Math.max(10, (wide ? Math.floor((columns - 1) / 2) : columns) - 4 - 2);
  const models = report.models
    .slice(0, ui.topModels)
    .map((row) => [
      row.model ?? ui.unknownModel,
      row.provider,
      formatTokens(row.requests, ui),
      formatTokens(row.tokens, ui),
      row.cost === null
        ? ui.missing
        : row.costPartial
          ? fill(ui.partialCost, { value: formatCost(row.cost, ui) })
          : formatCost(row.cost, ui),
    ]);
  const tools = report.tools
    .slice(0, ui.topTools)
    .map((row) => [row.name, formatTokens(row.calls, ui), formatTokens(row.failures, ui)]);
  return (
    <div className={`flex ${wide ? "flex-row" : "flex-col"} gap-1`}>
      <div className={wide ? "flex-1 min-w-0" : ""}>
        <Card heading={ui.modelsHeading}>
          <Grid
            width={width}
            empty={ui.noModels}
            columns={[
              { title: ui.columnModel },
              { title: ui.columnProvider, width: 16 },
              { title: ui.columnRequests, width: 6, right: true },
              { title: ui.columnTokens, width: 10, right: true },
              { title: ui.columnCost, width: 10, right: true },
            ]}
            rows={models}
          />
        </Card>
      </div>
      <div className={wide ? "flex-1 min-w-0" : ""}>
        <Card heading={ui.toolsHeading}>
          <Grid
            width={width}
            empty={ui.noTools}
            columns={[
              { title: ui.columnTool },
              { title: ui.columnCalls, width: 7, right: true },
              { title: ui.columnFailures, width: 7, right: true },
            ]}
            rows={tools}
          />
        </Card>
      </div>
    </div>
  );
}

function Plot({
  report,
  ui,
  metric,
}: {
  report: StatsReport;
  ui: StatsConfig;
  metric: StatsMetric;
}) {
  const { columns } = useRenderContext().viewport;
  const chart = chartOf(ui, metric);
  const empty = report.days.every((day) => chart.value(day) === 0);
  return (
    <Card heading={chart.heading}>
      {empty ? (
        <span className="text-subtle">{ui.noData}</span>
      ) : (
        <Chart
          label={chart.heading}
          mode={ui.chartMode}
          width={Math.max(20, columns - 8)}
          height={ui.chartHeight}
          points={report.days.map((day) => ({
            id: day.day,
            label: day.day.slice(5),
            value: chart.value(day),
          }))}
        />
      )}
    </Card>
  );
}

/** Tokens, cost, models, cache use, sessions, messages and tools over a time range. */
export function StatsView({
  page,
  book,
  actions,
  now,
}: {
  readonly page: Store<StatsState>;
  readonly book: StatsBook;
  readonly actions: StatsActions;
  readonly now: () => number;
}): ReactElement {
  const { config } = useEnvironment();
  const ui = config.stats;
  const state = useStore(page, (s) => s);
  const revision = useStore(book.revision, (value) => value);
  const days = ui.rangeDays[state.range];
  // Only a changed ledger, range or day boundary recomputes; a repaint reuses the report.
  const report = useMemo(
    () => aggregate(book.ledger, { now: now(), days, utc: ui.utc }),
    [book, revision, days, ui.utc, now],
  );
  const onKey = (event: PageKey): boolean => {
    const is = (chord: string): boolean => chord !== "" && matchesChord(event, chord);
    if (event.modifiers.length === 0 && event.key === "Escape") actions.close();
    else if (is(ui.keyShort)) page.set((s) => ({ ...s, range: "short" }));
    else if (is(ui.keyMedium)) page.set((s) => ({ ...s, range: "medium" }));
    else if (is(ui.keyLong)) page.set((s) => ({ ...s, range: "long" }));
    else if (is(ui.keyMetric)) {
      page.set((s) => ({
        ...s,
        metric: METRICS[(METRICS.indexOf(s.metric) + 1) % METRICS.length] ?? s.metric,
      }));
    } else if (is(ui.keySync)) actions.read();
    else return false;
    return true;
  };
  const status = state.reading
    ? fill(ui.reading, { done: state.read })
    : state.failure !== undefined
      ? fill(ui.failed, { reason: state.failure })
      : state.unsupported
        ? ui.unsupported
        : state.more
          ? fill(ui.more, { key: ui.keySync })
          : report.undated > 0
            ? fill(ui.undated, { count: formatTokens(report.undated, ui) })
            : undefined;
  return (
    <PageShell
      title={ui.title}
      hints={ui.hints}
      onKey={onKey}
      close={{ label: ui.close, run: actions.close }}
    >
      <div className="flex flex-col flex-1 min-h-0 overflow-y-auto gap-1 px-2 py-1">
        <div className="flex flex-row gap-2">
          {RANGES.map((range) => (
            <Chip key={range} tone={range === state.range ? "accent" : "neutral"}>
              {fill(ui.rangeLabel, { days: ui.rangeDays[range] })}
            </Chip>
          ))}
        </div>
        <Summary report={report} ui={ui} />
        {status !== undefined && (
          <span className={state.failure === undefined ? "text-subtle" : "text-danger"}>
            {status}
          </span>
        )}
        <Plot report={report} ui={ui} metric={state.metric} />
        <Tables report={report} ui={ui} />
      </div>
    </PageShell>
  );
}
