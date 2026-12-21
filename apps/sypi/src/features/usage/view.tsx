import type { ReactElement } from "react";
import type { UsageConfig } from "../../config/domains/usage.ts";
import type { Certainty, ContextView, Measured, SessionUsage } from "../../runtime/control.ts";
import type { ToolCost } from "../../runtime/tools.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  KeyValue,
  Loading,
  ProgressBar,
  SectionHeader,
  Skeleton,
  Stats,
  gap,
  gapY,
  px,
  useMetrics,
  type Tone,
} from "../../ui/index.ts";
import { PageShell } from "../page-shell.tsx";
import type { ResetsModel } from "./resets-model.ts";
import { ResetsSection, resetHints } from "./resets-view.tsx";

/** What the runtime said about the session's totals. */
export type UsageReadout =
  | { readonly kind: "unsupported" }
  | { readonly kind: "no-session" }
  | { readonly kind: "measured"; readonly totals: SessionUsage };

export type UsageLoad =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly reason: string }
  | {
      readonly kind: "loaded";
      readonly usage: UsageReadout;
      readonly context: ContextView | undefined;
      readonly tools: readonly ToolCost[];
    };

export interface UsagePage {
  readonly open: boolean;
  readonly load: UsageLoad;
}

export const createUsagePage = (): Store<UsagePage> =>
  createStore<UsagePage>({ open: false, load: { kind: "loading" } });

const TAG_TONE: Readonly<Record<Certainty, Tone>> = {
  known: "success",
  estimated: "warning",
  unavailable: "muted",
};

/** Cells the context share bar spans. */
const BAR_CELLS = 24;

const tokens = (value: number): string => value.toLocaleString("en-US");

function MeasuredValue({
  measured,
  format,
  ui,
}: {
  readonly measured: Measured;
  readonly format: (value: number) => string;
  readonly ui: UsageConfig;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className={`flex flex-row items-center min-w-0 ${gap(1)}`}>
      <span className={`shrink-0 ${theme.typography.strong} text-ink`}>
        {measured.value === null ? ui.missing : format(measured.value)}
      </span>
      <Badge tone={TAG_TONE[measured.certainty]}>{ui[measured.certainty]}</Badge>
      <span className="min-w-0 flex-1 truncate text-subtle">{measured.source}</span>
    </div>
  );
}

/** The share of the window, as sure as the count it divides. */
function share(context: ContextView): Measured {
  const certainty =
    context.ratio === null ? "unavailable" : (context.input?.certainty ?? "estimated");
  return {
    value: certainty === "unavailable" ? null : context.ratio,
    certainty,
    source: context.reason,
  };
}

const MISSING: Measured = { value: null, certainty: "unavailable", source: "" };

function Sections({
  load,
  ui,
}: {
  readonly load: Extract<UsageLoad, { kind: "loaded" }>;
  readonly ui: UsageConfig;
}): ReactElement {
  const { usage, context } = load;
  const width =
    Math.max(...[ui.input, ui.output, ui.cost, ui.used, ui.window, ui.share].map((l) => l.length)) +
    1;
  const used = context === undefined ? undefined : share(context);
  const formatCost = (value: number): string => fill(ui.costFormat, { value: value.toFixed(4) });

  return (
    <>
      <Card compact>
        <SectionHeader title={ui.sessionHeading} />
        {usage.kind === "unsupported" && <span className="text-subtle">{ui.unsupported}</span>}
        {usage.kind === "no-session" && <span className="text-subtle">{ui.noSession}</span>}
        {usage.kind === "measured" && (
          <>
            <span className="text-subtle">
              {fill(ui.requests, { count: usage.totals.requests })}
            </span>
            <KeyValue
              keyWidth={width}
              rows={[
                [
                  ui.input,
                  <MeasuredValue key="in" measured={usage.totals.input} format={tokens} ui={ui} />,
                ],
                [
                  ui.output,
                  <MeasuredValue
                    key="out"
                    measured={usage.totals.output}
                    format={tokens}
                    ui={ui}
                  />,
                ],
                [
                  ui.cost,
                  <MeasuredValue
                    key="cost"
                    measured={usage.totals.cost}
                    format={formatCost}
                    ui={ui}
                  />,
                ],
              ]}
            />
          </>
        )}
      </Card>
      <Card compact>
        <SectionHeader title={ui.contextHeading} />
        {context === undefined || used === undefined ? (
          <span className="text-subtle">{ui.noContext}</span>
        ) : (
          <>
            <KeyValue
              keyWidth={width}
              rows={[
                [
                  ui.used,
                  <MeasuredValue
                    key="used"
                    measured={context.input ?? MISSING}
                    format={tokens}
                    ui={ui}
                  />,
                ],
                [
                  ui.window,
                  <MeasuredValue
                    key="window"
                    measured={context.window ?? MISSING}
                    format={tokens}
                    ui={ui}
                  />,
                ],
                [
                  ui.share,
                  <MeasuredValue
                    key="share"
                    measured={used}
                    format={(value) => `${Math.round(value * 100)}%`}
                    ui={ui}
                  />,
                ],
              ]}
            />
            {used.value !== null && (
              <ProgressBar
                value={Math.round(used.value * 100)}
                width={BAR_CELLS}
                tone="accent"
                label={ui.share}
              />
            )}
          </>
        )}
      </Card>
      {load.tools.length > 0 && (
        <Card compact>
          <SectionHeader title={ui.toolsHeading} />
          <KeyValue
            keyWidth={Math.max(ui.toolsTotal.length, ...load.tools.map((t) => t.name.length)) + 1}
            rows={[
              ...load.tools.map((tool): [string, ReactElement] => [
                tool.name,
                <span key={tool.name}>
                  {tool.basis === "name"
                    ? `${tokens(tool.tokens)} (${ui.nameOnly})`
                    : tokens(tool.tokens)}
                </span>,
              ]),
              [
                ui.toolsTotal,
                <span key="total">{tokens(load.tools.reduce((n, t) => n + t.tokens, 0))}</span>,
              ],
            ]}
          />
          <span className="text-subtle">{ui.toolsNote}</span>
        </Card>
      )}
      {usage.kind === "measured" && (
        <Stats
          columns={3}
          items={[
            {
              label: "Requests",
              value: String(usage.totals.requests),
            },
            {
              label: "Total tokens",
              value:
                usage.totals.input.value !== null || usage.totals.output.value !== null
                  ? tokens((usage.totals.input.value ?? 0) + (usage.totals.output.value ?? 0))
                  : ui.missing,
              tone: TAG_TONE[usage.totals.input.certainty],
            },
            {
              label: "Context fill",
              value:
                used !== undefined && used.value !== null
                  ? `${Math.round(used.value * 100)}%`
                  : ui.missing,
              tone: used === undefined ? "muted" : TAG_TONE[used.certainty],
            },
          ]}
        />
      )}
    </>
  );
}

/** Tokens, cost and context use of the session, each tagged known, estimated or unavailable. */
export function UsageView({
  page,
  resets,
}: {
  readonly page: Store<UsagePage>;
  readonly resets: ResetsModel;
}): ReactElement {
  const { config } = useEnvironment();
  const ui = config.usage;
  const state = useStore(page, (s) => s);
  const mode = useStore(resets.state, (s) => s.mode);
  const saved = config.savedResets;
  const metrics = useMetrics();
  const close = (): void => page.set((s) => ({ ...s, open: false }));
  const load = state.load;
  const allEmpty =
    load.kind === "loaded" &&
    load.usage.kind !== "measured" &&
    load.context === undefined &&
    load.tools.length === 0 &&
    !saved.enabled;
  return (
    <PageShell
      title={ui.title}
      hints={(saved.enabled ? resetHints(saved, mode) : undefined) ?? ui.hints}
      notice={load.kind === "failed" ? load.reason : undefined}
      close={{ label: ui.close, run: close }}
      onKey={(event) => {
        if (event.modifiers.length > 0) return false;
        if (saved.enabled && mode !== "view") {
          if (event.key === "Escape") resets.cancel();
          else if (event.key === "ArrowUp") resets.select(-1);
          else if (event.key === "ArrowDown") resets.select(1);
          else if (event.key === "Enter") {
            if (mode === "pick") resets.choose();
            else if (mode === "confirm") void resets.confirm();
          } else return false;
          return true;
        }
        if (event.key !== "Escape") return false;
        close();
        return true;
      }}
    >
      {load.kind === "loading" && (
        <div className={`${px(metrics.page)} py-row-1`}>
          <Loading label={ui.loading} />
          <Skeleton rows={3} />
        </div>
      )}
      {load.kind === "failed" && <ErrorState title={ui.title} detail={load.reason} />}
      {allEmpty && (
        <EmptyState
          icon="chart"
          title={load.usage.kind === "unsupported" ? ui.unsupported : ui.noSession}
          hint={ui.noContext}
        />
      )}
      {load.kind === "loaded" && !allEmpty && (
        <div className={`flex flex-col ${gapY(1)} ${px(metrics.page)} py-row-1`}>
          <Sections load={load} ui={ui} />
          {saved.enabled && <ResetsSection model={resets} />}
        </div>
      )}
    </PageShell>
  );
}
