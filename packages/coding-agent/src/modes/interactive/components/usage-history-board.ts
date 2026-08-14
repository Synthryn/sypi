import {
  clampLines,
  getKeybindings,
  truncateToWidth,
  visibleWidth,
  type CancelClaim,
  type Component,
  type RenderContext,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import type {
  LocalUsageHistory,
  LocalUsageRun,
  LocalUsageTotals,
} from "../../../core/local-usage-history.ts";
import { formatTelemetryDuration } from "../../../core/local-telemetry-summary.ts";
import { tuiComponent } from "../../../core/tui/component.ts";
import type { BoundTheme } from "../../../core/tui/span.ts";

const DEFAULT_VIEWPORT_ROWS = 16;
const SEGMENT_SEPARATOR = " · ";

export interface UsageHistoryBoardOptions {
  readonly history: LocalUsageHistory;
  readonly telemetryEnabled: boolean;
  readonly theme: BoundTheme;
  readonly done: () => void;
  readonly requestRender?: () => void;
}

export interface UsageHistoryBoard extends Component {
  readonly inputLayer: TuiInputLayer;
  readonly cancelClaim: CancelClaim;
  handleInput(data: string): void;
}

/** Complete usage-history controls, compacted when the frame is narrow. */
export function usageHistoryLegend(width: number): string[] {
  return [
    width < 18
      ? "↑↓ pg wh esc"
      : width < 32
        ? "↑↓/pg/wheel · esc"
        : "up/down or wheel scroll · pgup/pgdn page · esc close",
  ];
}

function count(value: number): string {
  return Math.max(0, value).toLocaleString("en-US");
}

function cost(value: number): string {
  return `$${Math.max(0, value).toFixed(4)}`;
}

function totalTokens(run: LocalUsageRun | LocalUsageTotals): number {
  return run.inputTokens + run.outputTokens + run.cacheReadTokens + run.cacheWriteTokens;
}

function timestamp(value: number, width: number): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "time unavailable";
  const iso = date.toISOString();
  return width < 20 ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;
}

function modelLabel(run: LocalUsageRun): string {
  if (run.provider !== undefined && run.model !== undefined) return `${run.provider}/${run.model}`;
  return run.provider ?? run.model ?? "provider/model unavailable";
}

function packSegments(segments: readonly string[], width: number): string[] {
  const columns = Math.max(1, width);
  const lines: string[] = [];
  let current = "";
  for (const raw of segments) {
    const segment =
      visibleWidth(raw) <= columns ? raw : truncateToWidth(raw, columns, columns > 1 ? "…" : "");
    const candidate = current === "" ? segment : `${current}${SEGMENT_SEPARATOR}${segment}`;
    if (current !== "" && visibleWidth(candidate) > columns) {
      lines.push(current);
      current = segment;
    } else {
      current = candidate;
    }
  }
  if (current !== "") lines.push(current);
  return lines;
}

function recordingLine(enabled: boolean, theme: BoundTheme): string {
  return enabled
    ? theme.fg("success", "recording on · local only")
    : theme.fg("warning", "recording off · saved history only");
}

function emptyLines(
  history: Extract<LocalUsageHistory, { status: "missing" | "ready" }>,
  telemetryEnabled: boolean,
  theme: BoundTheme,
): string[] {
  const hasEmptyDatabase = history.status === "ready";
  if (!telemetryEnabled) {
    return [
      recordingLine(false, theme),
      "",
      theme.fg("warning", "usage: local telemetry is off"),
      "enable it in /settings diagnostics to record future runs",
    ];
  }
  return [
    recordingLine(true, theme),
    "",
    theme.bold(hasEmptyDatabase ? "usage: local history is empty" : "usage: no local history yet"),
    "complete a run to record tokens, cost, duration, turns, and tools",
  ];
}

function unavailableLines(
  history: Extract<LocalUsageHistory, { status: "unavailable" }>,
  telemetryEnabled: boolean,
  theme: BoundTheme,
): string[] {
  return [
    recordingLine(telemetryEnabled, theme),
    "",
    theme.fg("warning", "usage: local telemetry unavailable"),
    history.error,
  ];
}

function responsiveTotalsLines(
  totals: LocalUsageTotals,
  enabled: boolean,
  theme: BoundTheme,
  width: number,
): string[] {
  const completion =
    totals.completedRunCount === totals.runCount
      ? []
      : [`${count(totals.completedRunCount)}/${count(totals.runCount)} complete`];
  return [
    recordingLine(enabled, theme),
    "",
    theme.bold("all recorded runs"),
    ...packSegments(
      [
        `${count(totals.runCount)} runs`,
        `${count(totals.turnCount)} turns`,
        `${count(totals.toolCallCount)} tools`,
        ...completion,
      ],
      width,
    ),
    ...packSegments(
      [
        `${count(totalTokens(totals))} tokens`,
        cost(totals.costUsd),
        formatTelemetryDuration(totals.durationMs),
      ],
      width,
    ),
    ...packSegments(
      [
        `${count(totals.inputTokens)} in`,
        `${count(totals.outputTokens)} out`,
        `${count(totals.cacheReadTokens)} cache read`,
        `${count(totals.cacheWriteTokens)} cache write`,
      ],
      width,
    ),
    "",
    theme.bold("recent runs"),
  ];
}

function runLines(run: LocalUsageRun, width: number, theme: BoundTheme): string[] {
  const duration =
    run.endedAt === undefined
      ? "incomplete"
      : formatTelemetryDuration(Math.max(0, run.endedAt - run.startedAt));
  return [
    ...packSegments([timestamp(run.startedAt, width), modelLabel(run)], width).map((line) =>
      theme.fg("muted", line),
    ),
    ...packSegments(
      [
        `${count(totalTokens(run))} tokens`,
        cost(run.costUsd),
        duration,
        `${count(run.turnCount)} turns`,
        `${count(run.toolCallCount)} tools`,
      ],
      width,
    ),
    "",
  ];
}

/** Local run-history board; provider subscription usage remains a separate surface. */
export function createUsageHistoryBoard(options: UsageHistoryBoardOptions): UsageHistoryBoard {
  const requestRender = options.requestRender ?? (() => undefined);
  let viewportRows = DEFAULT_VIEWPORT_ROWS;
  let scroll = 0;
  let historyRows = 0;
  let visibleHistoryRows = 1;

  const scrollBy = (delta: number): void => {
    const next = Math.max(
      0,
      Math.min(scroll + delta, Math.max(0, historyRows - visibleHistoryRows)),
    );
    if (next === scroll) return;
    scroll = next;
    requestRender();
  };

  const renderBoard = (width: number, rows: number, context?: RenderContext): string[] => {
    const availableRows = Math.max(1, Math.floor(rows));
    if (options.history.status === "unavailable") {
      return unavailableLines(options.history, options.telemetryEnabled, options.theme).slice(
        0,
        availableRows,
      );
    }
    if (options.history.status === "missing" || options.history.runs.length === 0) {
      return emptyLines(options.history, options.telemetryEnabled, options.theme).slice(
        0,
        availableRows,
      );
    }

    const header = responsiveTotalsLines(
      options.history.totals,
      options.telemetryEnabled,
      options.theme,
      width,
    );
    const history = options.history.runs.flatMap((run) => runLines(run, width, options.theme));
    historyRows = history.length;
    const remaining = Math.max(0, availableRows - header.length);
    const showIndicator = historyRows > remaining && remaining > 1;
    visibleHistoryRows = Math.max(1, remaining - (showIndicator ? 1 : 0));
    scroll = Math.min(scroll, Math.max(0, historyRows - visibleHistoryRows));
    const visible = remaining === 0 ? [] : history.slice(scroll, scroll + visibleHistoryRows);
    if (visible.length > 0) {
      context?.publish({
        id: "usage-history-scroll",
        column: 0,
        row: Math.min(header.length, availableRows),
        width: Math.max(1, width),
        height: visible.length,
        wheelOnly: true,
        handlePointer: (intent): void => {
          if (intent.kind === "scroll") scrollBy(intent.delta);
          else if (intent.kind === "dismiss") options.done();
        },
      });
    }
    const indicator = showIndicator
      ? [options.theme.fg("muted", `(${scroll + 1}-${scroll + visible.length}/${historyRows})`)]
      : [];
    return [...header, ...visible, ...indicator].slice(0, availableRows);
  };

  const keybindings = getKeybindings();
  const handleInput = (data: string): void => {
    if (keybindings.matches(data, "tui.select.cancel")) {
      options.done();
      return;
    }
    if (keybindings.matches(data, "tui.select.up")) {
      scrollBy(-1);
      return;
    }
    if (keybindings.matches(data, "tui.select.down")) {
      scrollBy(1);
      return;
    }
    if (keybindings.matches(data, "tui.select.pageUp")) {
      scrollBy(-visibleHistoryRows);
      return;
    }
    if (keybindings.matches(data, "tui.select.pageDown")) scrollBy(visibleHistoryRows);
  };

  const managed = tuiComponent({
    render: (width, context) => renderBoard(width, viewportRows, context),
    stateKey: () => `${viewportRows}:${scroll}:${historyRows}:${visibleHistoryRows}`,
    handleInput,
  });
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
    },
  };
  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => true,
    settle: options.done,
  };
  const render = (width: number, context?: RenderContext): string[] => {
    if (context === undefined) return managed.render(width);
    const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    return clampLines(renderBoard(columns, viewportRows, context), columns);
  };

  return {
    inputLayer,
    cancelClaim,
    handleInput,
    render,
    renderViewport: (width, rows, context) => {
      viewportRows = Math.max(1, Math.floor(rows));
      managed.invalidate();
      return render(width, context);
    },
    invalidate: (): void => managed.invalidate(),
  };
}
