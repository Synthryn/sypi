import { keyHints, keyText } from "../../features/hint-keys.ts";
import { useMemo, useState, type ReactElement } from "react";
import { Chart, useRenderContext, type DirectLayoutEvent } from "@synthryn/sytui";
import type { StatsConfig, StatsMetric, StatsRange } from "../../config/domains/stats.ts";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../../features/composer/model.ts";
import { PageShell, type PageKey } from "../../features/page-shell.tsx";
import { Card } from "../../features/ui.tsx";
import { Segmented } from "../../ui/segmented.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { gap, gapY, px, py } from "../../ui/space.ts";
import { TabStrip } from "../../ui/tabs.tsx";
import { aggregate, type DayFigures, type StatsReport } from "./aggregate.ts";
import type { StatsBook } from "../../features/ledger/book.ts";
import { formatCost, formatShare, formatTokens } from "../../features/ledger/format.ts";
import { Grid, type GridColumn } from "./grid.tsx";
import { METRICS, TABS, type StatsState, type StatsTab } from "./page.ts";
import { dayKey } from "../../features/ledger/ledger.ts";
import { floorDay, type RollupStore } from "../../features/ledger/rollups.ts";
import { CacheTab, ErrorsTab, SpeedTab, TRACE_ROWS, TracesTab, type TabData } from "./tabs.tsx";
import { fill } from "../../text/template.ts";

export interface TabSource {
  readonly store: RollupStore | undefined;
  readonly profile: () => string | undefined;
  /** Bumped whenever the store may have changed. */
  readonly revision: Store<number>;
  /** Why there is no store. */
  readonly failure: string | undefined;
}

export interface StatsActions {
  readonly close: () => void;
  readonly read: () => void;
}

const tabLabel = (ui: StatsConfig, tab: StatsTab): string =>
  tab === "overview"
    ? ui.tabOverview
    : tab === "speed"
      ? ui.tabSpeed
      : tab === "cache"
        ? ui.tabCache
        : tab === "errors"
          ? ui.tabErrors
          : ui.tabTraces;

const RANGES: readonly StatsRange[] = ["short", "medium", "long"];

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
    <div className={`flex flex-row flex-1 min-w-0 ${gap(1)}`}>
      <span className="text-subtle">{label}</span>
      <span className="min-w-0 truncate text-ink">{value}</span>
    </div>
  );
}

function Summary({ report, ui }: { readonly report: StatsReport; readonly ui: StatsConfig }) {
  const { columns } = useRenderContext().viewport;
  const { config } = useEnvironment();
  const narrow = columns < config.responsive.narrowColumns;
  const cost =
    report.cost === null
      ? ui.missing
      : report.costPartial
        ? fill(ui.partialCost, { value: formatCost(report.cost, ui) })
        : formatCost(report.cost, ui);
  const figures: readonly (readonly [string, string])[] = [
    [ui.requests, formatTokens(report.requests, ui)],
    [ui.input, formatTokens(report.input, ui)],
    [ui.output, formatTokens(report.output, ui)],
    [ui.cost, cost],
    [ui.cacheHit, report.cacheHit === null ? ui.missing : formatShare(report.cacheHit)],
    [ui.sessions, String(report.sessions)],
    [ui.messages, formatTokens(report.messages, ui)],
  ];
  // A phone shows them two to a row, each pair sharing the width, rather than wrapping ragged.
  const rows = narrow
    ? figures.flatMap((_, at) => (at % 2 === 0 ? [figures.slice(at, at + 2)] : []))
    : [figures];
  return (
    <div className="flex flex-col">
      {rows.map((row) => (
        <div key={row[0]?.[0] ?? ""} className={`flex flex-row ${gap(2)}`}>
          {row.map(([label, value]) => (
            <Figure key={label} label={label} value={value} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The models table keeps what fits `width`: provider goes first, then the request count. */
function modelGrid(
  width: number,
  ui: StatsConfig,
  models: readonly Record<"model" | "provider" | "requests" | "tokens" | "cost", string>[],
): { readonly columns: readonly GridColumn[]; readonly rows: readonly (readonly string[])[] } {
  const model: GridColumn = { title: ui.columnModel };
  const provider: GridColumn = { title: ui.columnProvider, width: 16 };
  const requests: GridColumn = { title: ui.columnRequests, width: 6, right: true };
  const tokens: GridColumn = { title: ui.columnTokens, width: 10, right: true };
  const cost: GridColumn = { title: ui.columnCost, width: 10, right: true };
  const full = width >= 56;
  const mid = width >= 42;
  return {
    columns: full
      ? [model, provider, requests, tokens, cost]
      : mid
        ? [model, requests, tokens, cost]
        : [model, { ...tokens, width: 8 }, { ...cost, width: 8 }],
    rows: models.map((m) =>
      full
        ? [m.model, m.provider, m.requests, m.tokens, m.cost]
        : mid
          ? [m.model, m.requests, m.tokens, m.cost]
          : [m.model, m.tokens, m.cost],
    ),
  };
}

function Tables({
  report,
  ui,
  pane,
}: {
  readonly report: StatsReport;
  readonly ui: StatsConfig;
  readonly pane: number;
}) {
  const wide = pane >= ui.sideBySide;
  // Cells inside a card: its border and padding take 6, the gap between two cards 1.
  const width = Math.max(10, (wide ? Math.floor((pane - 1) / 2) : pane) - 6);
  const models = report.models.slice(0, ui.topModels).map((row) => ({
    model: row.model ?? ui.unknownModel,
    provider: row.provider,
    requests: formatTokens(row.requests, ui),
    tokens: formatTokens(row.tokens, ui),
    cost:
      row.cost === null
        ? ui.missing
        : row.costPartial
          ? fill(ui.partialCost, { value: formatCost(row.cost, ui) })
          : formatCost(row.cost, ui),
  }));
  const modelColumns = modelGrid(width, ui, models);
  const tools = report.tools
    .slice(0, ui.topTools)
    .map((row) => [row.name, formatTokens(row.calls, ui), formatTokens(row.failures, ui)]);
  return (
    <div className={`flex w-full min-w-0 ${wide ? `flex-row ${gap(1)}` : `flex-col ${gapY(1)}`}`}>
      <div className={wide ? "flex-1 min-w-0" : ""}>
        <Card heading={ui.modelsHeading}>
          <Grid
            width={width}
            empty={ui.noModels}
            columns={modelColumns.columns}
            rows={modelColumns.rows}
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
  pane,
}: {
  report: StatsReport;
  ui: StatsConfig;
  metric: StatsMetric;
  pane: number;
}) {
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
          width={Math.max(20, pane - 6)}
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

export function StatsView({
  page,
  book,
  actions,
  now,
  tabs,
}: {
  readonly page: Store<StatsState>;
  readonly book: StatsBook;
  readonly tabs: TabSource;
  readonly actions: StatsActions;
  readonly now: () => number;
}): ReactElement {
  const { config } = useEnvironment();
  const { page: pad } = useMetrics();
  const { columns } = useRenderContext().viewport;
  // The pane is narrower than the window beside a docked sidebar: the body's own box is measured.
  const [room, setRoom] = useState<number>();
  const pane = room ?? columns - 2 * pad;
  const ui = config.stats;
  const rangeLabel = columns < config.responsive.narrowColumns ? ui.rangeLabelShort : ui.rangeLabel;
  const state = useStore(page, (s) => s);
  const revision = useStore(book.revision, (value) => value);
  const days = ui.rangeDays[state.range];
  // Only a changed ledger, range or day boundary recomputes; a repaint reuses the report.
  const report = useMemo(
    () => aggregate(book.ledger, { now: now(), days, utc: ui.utc }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `revision` is the invalidation trigger for the in-place mutated `book.ledger`
    [book, revision, days, ui.utc, now],
  );
  const stored = useStore(tabs.revision, (value) => value);
  const profile = tabs.profile();
  const data = useMemo((): TabData | undefined => {
    if (tabs.store === undefined || profile === undefined) return undefined;
    const since = floorDay(dayKey(now(), ui.utc), days);
    return {
      speed: tabs.store.speed(profile, since),
      cache: tabs.store.cache(profile, since),
      errors: tabs.store.errors(profile, since),
      failed: tabs.store.traces(profile, 5, true),
      traces: tabs.store.traces(profile, TRACE_ROWS),
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `stored` is the invalidation trigger for the store's rows
  }, [tabs, profile, stored, days, ui.utc, now]);
  const rows = data?.traces.length ?? 0;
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
    else if (is(ui.keyTab)) {
      page.set((s) => ({
        ...s,
        tab: TABS[(TABS.indexOf(s.tab) + 1) % TABS.length] ?? s.tab,
        detail: false,
      }));
    } else if (state.tab === "traces" && event.modifiers.length === 0 && event.key === "ArrowDown")
      page.set((s) => ({ ...s, trace: Math.min(Math.max(0, rows - 1), s.trace + 1) }));
    else if (state.tab === "traces" && event.modifiers.length === 0 && event.key === "ArrowUp")
      page.set((s) => ({ ...s, trace: Math.max(0, s.trace - 1) }));
    else if (state.tab === "traces" && event.modifiers.length === 0 && event.key === "Enter")
      page.set((s) => ({ ...s, detail: !s.detail }));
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
          ? fill(ui.more, { key: keyText(ui.keySync) })
          : report.undated > 0
            ? fill(ui.undated, { count: formatTokens(report.undated, ui) })
            : undefined;
  return (
    <PageShell
      title={ui.title}
      hints={keyHints(ui.hints, ui)}
      onKey={onKey}
      close={{ label: ui.close, run: actions.close }}
    >
      <div
        className={`flex flex-col flex-1 min-h-0 overflow-y-auto ${gapY(1)} ${py(1)} ${px(pad)}`}
      >
        <div className="flex flex-row">
          <Segmented
            label={ui.title}
            value={state.range}
            onChange={(range) => page.set((s) => ({ ...s, range: range as StatsRange }))}
            segments={RANGES.map((range) => ({
              id: range,
              label: fill(rangeLabel, { days: ui.rangeDays[range] }),
            }))}
          />
        </div>
        <TabStrip
          label={ui.title}
          testId="stats-tab"
          selected={state.tab}
          onSelect={(tab) => page.set((s) => ({ ...s, tab: tab as StatsTab, detail: false }))}
          items={TABS.map((tab) => ({ id: tab, label: tabLabel(ui, tab) }))}
        />
        {status !== undefined && (
          <span className={state.failure === undefined ? "text-subtle" : "text-danger"}>
            {status}
          </span>
        )}
        <div
          className={`flex flex-col shrink-0 w-full min-w-0 ${gapY(1)}`}
          onLayoutChange={(event: DirectLayoutEvent) => setRoom(event.contentRect.width)}
        >
          {state.tab === "overview" ? (
            <>
              <Summary report={report} ui={ui} />
              <Plot report={report} ui={ui} metric={state.metric} pane={pane} />
              <Tables report={report} ui={ui} pane={pane} />
            </>
          ) : data === undefined ? (
            <span className="text-subtle">
              {tabs.failure === undefined
                ? ui.noTraces
                : fill(ui.noRollups, { reason: tabs.failure })}
            </span>
          ) : state.tab === "speed" ? (
            <SpeedTab data={data} ui={ui} pane={pane} />
          ) : state.tab === "cache" ? (
            <CacheTab data={data} ui={ui} pane={pane} />
          ) : state.tab === "errors" ? (
            <ErrorsTab data={data} ui={ui} pane={pane} />
          ) : (
            <TracesTab
              data={data}
              ui={ui}
              selected={state.trace}
              detail={state.detail}
              pane={pane}
            />
          )}
        </div>
      </div>
    </PageShell>
  );
}
