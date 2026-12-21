import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { StatsConfig } from "../../config/domains/stats.ts";
import { Card } from "../../features/ui.tsx";
import { formatCost, formatShare, formatTokens } from "../../features/ledger/format.ts";
import type {
  CacheRow,
  ErrorGroup,
  Percentiles,
  SpeedReport,
  TraceRow,
} from "../../features/ledger/rollups.ts";
import { fill } from "../../text/template.ts";
import { clockText } from "../../text/clock.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Grid, type GridColumn } from "./grid.tsx";

/** What the four tabs show, read from the rollup store for one profile and range. */
export interface TabData {
  readonly speed: SpeedReport;
  readonly cache: readonly CacheRow[];
  readonly errors: readonly ErrorGroup[];
  readonly failed: readonly TraceRow[];
  readonly traces: readonly TraceRow[];
}

/** Cells that fit a card on this window: its border and padding take 6, the page 2 a side. */
function useWidth(): number {
  const { columns } = useRenderContext().viewport;
  const { page } = useMetrics();
  return Math.max(10, columns - 2 * page - 6);
}

export const formatMs = (ms: number | null, missing: string): string =>
  ms === null ? missing : ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

const rate = (value: number): string => value.toFixed(value >= 100 ? 0 : 1);

/** The When column: the time of day as `turns.clock` writes it, wide enough for "12:05 PM". */
function useWhen(utc: boolean): { readonly of: (ms: number) => string; readonly width: number } {
  const { clock } = useEnvironment().config.turns;
  return { of: (ms) => clockText(ms, clock, utc), width: clock === "12h" ? 8 : 5 };
}

const modelName = (model: string | null, ui: StatsConfig): string => model ?? ui.unknownModel;

function percentileRows(
  ui: StatsConfig,
  report: SpeedReport,
  pick: "ttft" | "tps",
  show: (value: number) => string,
): readonly (readonly string[])[] {
  const cells = (name: string, stats: Percentiles | null): string[] =>
    stats === null
      ? [name, "0", ui.missing, ui.missing]
      : [name, String(stats.n), show(stats.p50), show(stats.p90)];
  return [
    cells(ui.allModels, report.overall[pick]),
    ...report.models.map((row) => cells(modelName(row.model, ui), row[pick])),
  ];
}

export function SpeedTab({ data, ui }: { readonly data: TabData; readonly ui: StatsConfig }) {
  const width = useWidth();
  const narrow = width < 40;
  const columns: readonly GridColumn[] = narrow
    ? [
        { title: ui.columnModel },
        { title: ui.columnP50, width: 7, right: true },
        { title: ui.columnP90, width: 7, right: true },
      ]
    : [
        { title: ui.columnModel },
        { title: ui.columnSamples, width: 5, right: true },
        { title: ui.columnP50, width: 8, right: true },
        { title: ui.columnP90, width: 8, right: true },
      ];
  const fit = (rows: readonly (readonly string[])[]) =>
    narrow ? rows.map((row) => [row[0] ?? "", row[2] ?? "", row[3] ?? ""]) : rows;
  const empty = data.speed.overall.ttft === null;
  return (
    <div className="flex flex-col gap-1">
      <Card heading={ui.speedHeading}>
        <Grid
          width={width}
          empty={ui.noSpeed}
          columns={columns}
          rows={
            empty
              ? []
              : fit(percentileRows(ui, data.speed, "ttft", (ms) => formatMs(ms, ui.missing)))
          }
        />
      </Card>
      <Card heading={ui.tpsHeading}>
        <Grid
          width={width}
          empty={ui.noSpeed}
          columns={columns}
          rows={empty ? [] : fit(percentileRows(ui, data.speed, "tps", rate))}
        />
        {data.speed.meanTps !== null && (
          <span className="text-subtle">
            {fill(ui.meanSpeed, { value: rate(data.speed.meanTps) })}
          </span>
        )}
      </Card>
    </div>
  );
}

export function CacheTab({ data, ui }: { readonly data: TabData; readonly ui: StatsConfig }) {
  const width = useWidth();
  const narrow = width < 44;
  const saved = (row: CacheRow): string =>
    row.saved === null ? ui.missing : formatCost(row.saved, ui);
  const columns: readonly GridColumn[] = narrow
    ? [
        { title: ui.columnModel },
        { title: ui.columnCached, width: 8, right: true },
        { title: ui.columnSaved, width: 8, right: true },
      ]
    : [
        { title: ui.columnModel },
        { title: ui.columnInput, width: 9, right: true },
        { title: ui.columnCached, width: 9, right: true },
        { title: ui.columnShare, width: 5, right: true },
        { title: ui.columnSaved, width: 8, right: true },
        { title: ui.columnWhy, width: 22 },
      ];
  const reasons = {
    first: ui.missFirst,
    model: ui.missModel,
    ttl: ui.missTtl,
    prefix: ui.missPrefix,
  } as const;
  const why = (row: CacheRow): string => {
    const top = row.misses[0];
    if (top === undefined) return ui.noMisses;
    const total = row.misses.reduce((sum, miss) => sum + miss.count, 0);
    return `${reasons[top.reason]} ${top.count}/${total}`;
  };
  const rows = data.cache.map((row) => {
    const share = row.input > 0 ? formatShare(row.cached / row.input) : ui.missing;
    return narrow
      ? [modelName(row.model, ui), formatTokens(row.cached, ui), saved(row)]
      : [
          modelName(row.model, ui),
          formatTokens(row.input, ui),
          formatTokens(row.cached, ui),
          share,
          saved(row),
          why(row),
        ];
  });
  return (
    <Card heading={ui.cacheHeading}>
      <Grid width={width} empty={ui.noCache} columns={columns} rows={rows} />
      <span className="text-subtle">{fill(ui.savedNote, { share: ui.cacheReadPercent })}</span>
    </Card>
  );
}

export function ErrorsTab({ data, ui }: { readonly data: TabData; readonly ui: StatsConfig }) {
  const when = useWhen(ui.utc);
  const width = useWidth();
  const narrow = width < 44;
  const groups = data.errors.map((group) =>
    narrow
      ? [group.kind, modelName(group.model, ui), String(group.count)]
      : [group.kind, group.provider, modelName(group.model, ui), String(group.count)],
  );
  const groupColumns: readonly GridColumn[] = narrow
    ? [
        { title: ui.columnKind, width: 9 },
        { title: ui.columnModel },
        { title: ui.columnCount, width: 5, right: true },
      ]
    : [
        { title: ui.columnKind, width: 9 },
        { title: ui.columnProvider, width: 16 },
        { title: ui.columnModel },
        { title: ui.columnCount, width: 5, right: true },
      ];
  const latest = data.failed.map((row) => [
    when.of(row.finishedAt),
    modelName(row.model, ui),
    row.outcome,
  ]);
  return (
    <div className="flex flex-col gap-1">
      <Card heading={ui.errorsHeading}>
        <Grid width={width} empty={ui.noErrors} columns={groupColumns} rows={groups} />
      </Card>
      <Card heading={ui.latestHeading}>
        <Grid
          width={width}
          empty={ui.noErrors}
          columns={[
            { title: ui.columnWhen, width: when.width },
            { title: ui.columnModel },
            { title: ui.columnOutcome, width: 9 },
          ]}
          rows={latest}
        />
      </Card>
    </div>
  );
}

/** How many recent requests the Traces tab lists; the kept ones are still all stored. */
export const TRACE_ROWS = 20;

export function TracesTab({
  data,
  ui,
  selected,
  detail,
}: {
  readonly data: TabData;
  readonly ui: StatsConfig;
  readonly selected: number;
  readonly detail: boolean;
}): ReactElement {
  const when = useWhen(ui.utc);
  const width = useWidth();
  const narrow = width < 50;
  const rows = data.traces.map((row, at) => {
    const mark = at === selected ? "> " : "  ";
    const name = `${mark}${modelName(row.model, ui)}`;
    const time = formatMs(row.durationMs, ui.missing);
    return narrow
      ? [name, row.outcome, time]
      : [
          when.of(row.finishedAt),
          name,
          row.outcome,
          time,
          formatMs(row.ttftMs, ui.missing),
          row.output === null ? ui.missing : formatTokens(row.output, ui),
        ];
  });
  const columns: readonly GridColumn[] = narrow
    ? [
        { title: ui.columnModel },
        { title: ui.columnOutcome, width: 9 },
        { title: ui.columnTime, width: 7, right: true },
      ]
    : [
        { title: ui.columnWhen, width: when.width },
        { title: ui.columnModel },
        { title: ui.columnOutcome, width: 9 },
        { title: ui.columnTime, width: 7, right: true },
        { title: ui.columnTtft, width: 7, right: true },
        { title: ui.columnOut, width: 7, right: true },
      ];
  const open = detail ? data.traces[selected] : undefined;
  return (
    <div className="flex flex-col gap-1">
      {open !== undefined && (
        <Card heading={ui.detailHeading}>
          <span className="text-ink">
            {fill(ui.detailLine, {
              model: modelName(open.model, ui),
              provider: open.provider,
              outcome: open.outcome,
              duration: formatMs(open.durationMs, ui.missing),
              ttft: formatMs(open.ttftMs, ui.missing),
              tokens: open.output === null ? ui.missing : formatTokens(open.output, ui),
            })}
          </span>
        </Card>
      )}
      <Card heading={ui.tracesHeading}>
        <Grid width={width} empty={ui.noTraces} columns={columns} rows={rows} />
      </Card>
    </div>
  );
}
