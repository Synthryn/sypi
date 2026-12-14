import type { ReactElement } from "react";
import type { UsageConfig } from "../../config/domains/usage.ts";
import type { Certainty, ContextView, Measured, SessionUsage } from "../../runtime/control.ts";
import { useStore } from "../../state/store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { PageShell } from "../page-shell.tsx";
import { Labelled } from "../ui.tsx";
import { Card, Chip, SectionHeader, type Tone } from "../../ui/surfaces.tsx";
import { gapY, px } from "../../ui/space.ts";
import { useMetrics } from "../../ui/metrics.ts";
import { fill } from "../../text/template.ts";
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
  unavailable: "neutral",
};

/** Cells the context share bar spans. */
const BAR_CELLS = 24;

function Row({
  label,
  measured,
  format,
  width,
}: {
  readonly label: string;
  readonly measured: Measured;
  readonly format: (value: number) => string;
  /** Cells of the label column, so the values line up. */
  readonly width: number;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.usage;
  return (
    <Labelled label={label} width={width}>
      <span className={`${theme.typography.strong} text-ink`}>
        {measured.value === null ? ui.missing : format(measured.value)}
      </span>
      <Chip tone={TAG_TONE[measured.certainty]} text={ui[measured.certainty]} />
      <span className="flex-1 text-subtle">{measured.source}</span>
    </Labelled>
  );
}

const tokens = (value: number): string => value.toLocaleString("en-US");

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

/** A track with the used share filled in the accent. */
function ShareBar({ ratio }: { readonly ratio: number }): ReactElement {
  const filled = Math.round(Math.min(1, Math.max(0, ratio)) * BAR_CELLS);
  return (
    <div className="flex flex-row bg-raised" style={{ width: `${BAR_CELLS}rem` }}>
      <div className="bg-accent" style={{ width: `${filled}rem` }} />
    </div>
  );
}

const MISSING: Measured = { value: null, certainty: "unavailable", source: "" };

function Sections({
  load,
  ui,
}: {
  readonly load: Extract<UsageLoad, { kind: "loaded" }>;
  readonly ui: UsageConfig;
}) {
  const { usage, context } = load;
  const width =
    Math.max(...[ui.input, ui.output, ui.cost, ui.used, ui.window, ui.share].map((l) => l.length)) +
    1;
  const used = context === undefined ? undefined : share(context);
  return (
    <>
      <Card>
        <SectionHeader title={ui.sessionHeading} />
        {usage.kind === "unsupported" && <span className="text-subtle">{ui.unsupported}</span>}
        {usage.kind === "no-session" && <span className="text-subtle">{ui.noSession}</span>}
        {usage.kind === "measured" && (
          <>
            <span className="text-subtle">
              {fill(ui.requests, { count: usage.totals.requests })}
            </span>
            <Row width={width} label={ui.input} measured={usage.totals.input} format={tokens} />
            <Row width={width} label={ui.output} measured={usage.totals.output} format={tokens} />
            <Row
              width={width}
              label={ui.cost}
              measured={usage.totals.cost}
              format={(value) => fill(ui.costFormat, { value: value.toFixed(4) })}
            />
          </>
        )}
      </Card>
      <Card>
        <SectionHeader title={ui.contextHeading} />
        {context === undefined || used === undefined ? (
          <span className="text-subtle">{ui.noContext}</span>
        ) : (
          <>
            <Row
              width={width}
              label={ui.used}
              measured={context.input ?? MISSING}
              format={tokens}
            />
            <Row
              width={width}
              label={ui.window}
              measured={context.window ?? MISSING}
              format={tokens}
            />
            <Row
              width={width}
              label={ui.share}
              measured={used}
              format={(value) => `${Math.round(value * 100)}%`}
            />
            {used.value !== null && <ShareBar ratio={used.value} />}
          </>
        )}
      </Card>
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
  return (
    <PageShell
      title={ui.title}
      hints={(saved.enabled ? resetHints(saved, mode) : undefined) ?? ui.hints}
      notice={state.load.kind === "failed" ? state.load.reason : undefined}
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
      {state.load.kind === "loading" && <span className="px-2 text-subtle">{ui.loading}</span>}
      {state.load.kind === "loaded" && (
        <div className={`flex flex-col ${gapY(1)} ${px(metrics.page)} py-row-1`}>
          <Sections load={state.load} ui={ui} />
          {saved.enabled && <ResetsSection model={resets} />}
        </div>
      )}
    </PageShell>
  );
}
